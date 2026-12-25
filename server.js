try {
  require('dotenv').config();
} catch (_) {}

const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const {
  getDb,
  closeDb,
  reloadDb,
  getDbStatus,
  testOnlineConfig,
  dateExpr,
  todayDateExpr,
  queryAll,
  queryOne,
  runSql,
  runTransaction,
  logActivity
} = require('./database/db');
const { saveDbConfig, getSafeDbConfig, isCloudHosted } = require('./database/config');
const {
  uploadProductImage,
  uploadOrReuseProductImage,
  findSharedImageForProduct,
  resolveSharedImagesForProducts,
  deleteImageIfUnused,
  getCachedOrFetchImage,
  getPublicImageUrl
} = require('./services/image-storage');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-stock-key';

function getUploadsProductsDir() {
  if (process.env.STOCK_DATA_DIR) {
    return path.join(process.env.STOCK_DATA_DIR, 'uploads', 'products');
  }
  return path.join(__dirname, 'public', 'uploads', 'products');
}

// Helper to get client IP
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || req.ip || '';
}

// Middleware
app.use(cors());
app.use(compression({
  filter: (req, res) => (req.path === '/api/events' ? false : compression.filter(req, res))
}));
app.use(express.json());
// Serve product uploads from active data directory (writable in desktop builds)
app.use('/uploads/products', (req, res, next) => {
  const uploadsDir = getUploadsProductsDir();
  express.static(uploadsDir)(req, res, next);
});
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// ============================================
// Initialize DB before starting
// ============================================
let dbReady = false;

async function initializeDb() {
  await getDb();
  dbReady = true;
  console.log('✅ Database ready');
}

// Middleware to ensure DB is ready
app.use((req, res, next) => {
  if (!dbReady && req.path.startsWith('/api') && req.path !== '/api/health') {
    return res.status(503).json({ error: 'Database initializing...' });
  }
  next();
});

// ============================================
// Real-Time SSE Event Bus (Zero DB queries on broadcast)
// ============================================
const sseClients = new Set();

function broadcastRealtimeEvent({ type, projectId = null, technicianId = null, meta = {} }) {
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify({ type, projectId, technicianId, meta, ts: Date.now() })}\n\n`;
  for (const client of sseClients) {
    try {
      if (client.user && client.user.role === 'technician') {
        if (technicianId && Number(client.technicianId) === Number(technicianId)) {
          client.res.write(payload);
        }
      } else {
        if (
          projectId === null ||
          client.projectId === 'all' ||
          !client.projectId ||
          Number(client.projectId) === Number(projectId)
        ) {
          client.res.write(payload);
        }
      }
    } catch (_) {
      sseClients.delete(client);
    }
  }
}

// Auth Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนทำรายการ', code: 'TOKEN_INVALID' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่', code: 'TOKEN_INVALID' });
    }
    req.user = user;
    next();
  });
}

// Protect all /api routes except public auth, health, SSE events (auth handled inside route), and cached product media
app.use('/api', (req, res, next) => {
  if (
    ['/auth/login', '/auth/forgot-password', '/auth/reset-password', '/health', '/events'].includes(req.path) ||
    req.path.startsWith('/media/products/')
  ) {
    return next();
  }
  return authenticateToken(req, res, next);
});

// Role Guards
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น', code: 'ADMIN_ONLY' });
  }
  next();
}

function requireWarehouseRole(req, res, next) {
  if (!req.user || !['admin', 'staff'].includes(req.user.role)) {
    return res.status(403).json({ error: 'เฉพาะเจ้าหน้าที่คลังเท่านั้น', code: 'TECHNICIAN_ONLY' });
  }
  next();
}

function requireHousekeepingRole(req, res, next) {
  if (!req.user || !['admin', 'staff', 'housekeeper'].includes(req.user.role)) {
    return res.status(403).json({ error: 'ไม่มีสิทธิ์เข้าถึงสต๊อกแม่บ้าน', code: 'HOUSEKEEPING_FORBIDDEN' });
  }
  next();
}

function requireTechnicianRole(req, res, next) {
  if (!req.user || req.user.role !== 'technician') {
    return res.status(403).json({ error: 'เฉพาะบัญชีช่างซ่อมบำรุงเท่านั้น', code: 'TECH_ROLE_REQUIRED' });
  }
  next();
}

// Project Context Resolution Middleware (live DB permission check)
function resolveProjectContext({ allowAllForAdmin = false } = {}) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนทำรายการ', code: 'TOKEN_INVALID' });
      }
      const rawId = req.headers['x-project-id'] !== undefined ? req.headers['x-project-id'] : req.query.project_id;
      const rawStr = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';

      if (req.user.role === 'admin') {
        if (allowAllForAdmin && rawStr.toLowerCase() === 'all') {
          req.projectId = null;
          req.project = null;
          req.allProjects = true;
          return next();
        }
        let project = null;
        if (rawStr && rawStr.toLowerCase() !== 'all') {
          const parsedId = parseInt(rawStr, 10);
          if (!Number.isNaN(parsedId)) {
            project = await queryOne('SELECT * FROM projects WHERE id = ? AND is_active = 1', [parsedId]);
          }
          if (!project) {
            return res.status(404).json({ error: 'ไม่พบโครงการที่ระบุ หรือโครงการถูกปิดใช้งาน', code: 'PROJECT_NOT_FOUND' });
          }
        } else {
          project = await queryOne('SELECT * FROM projects WHERE is_active = 1 ORDER BY is_default DESC, id ASC LIMIT 1');
          if (!project) {
            return res.status(403).json({ error: 'ไม่พบโครงการที่เปิดใช้งานในระบบ', code: 'NO_PROJECT_ASSIGNED' });
          }
        }
        req.projectId = Number(project.id);
        req.project = project;
        req.allProjects = false;
        return next();
      }

      if (['staff', 'housekeeper'].includes(req.user.role)) {
        const allowed = await queryAll(
          `SELECT p.*
           FROM projects p
           JOIN user_projects up ON up.project_id = p.id
           WHERE up.user_id = ? AND p.is_active = 1
           ORDER BY p.is_default DESC, p.id ASC`,
          [req.user.id]
        );
        if (allowed.length === 0) {
          return res.status(403).json({
            error: 'บัญชีของคุณยังไม่ได้รับมอบหมายโครงการ กรุณาติดต่อผู้ดูแลระบบ',
            code: 'NO_PROJECT_ASSIGNED'
          });
        }
        if (rawStr) {
          if (rawStr.toLowerCase() === 'all') {
            return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบเท่านั้นที่ดูข้อมูลทุกโครงการได้', code: 'PROJECT_FORBIDDEN' });
          }
          const parsedId = parseInt(rawStr, 10);
          const matched = allowed.find((p) => Number(p.id) === parsedId);
          if (!matched) {
            return res.status(403).json({ error: 'คุณไม่มีสิทธิ์เข้าถึงโครงการนี้', code: 'PROJECT_FORBIDDEN' });
          }
          req.projectId = Number(matched.id);
          req.project = matched;
          req.allProjects = false;
          return next();
        }
        req.projectId = Number(allowed[0].id);
        req.project = allowed[0];
        req.allProjects = false;
        return next();
      }

      return res.status(403).json({ error: 'เฉพาะเจ้าหน้าที่คลังเท่านั้น', code: 'TECHNICIAN_ONLY' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  };
}

// ============================================
// Health Check & Real-Time SSE Endpoint
// ============================================
app.get('/api/health', async (req, res) => {
  try {
    await queryOne('SELECT 1 as ok');
    const status = getDbStatus();
    res.json({
      ok: true,
      mode: status.mode,
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: err.message,
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    });
  }
});

app.get('/api/events', async (req, res) => {
  const authHeader = req.headers['authorization'];
  const headerToken = authHeader && authHeader.split(' ')[1];
  const token = String(req.query.token || headerToken || '').trim();

  if (!token) {
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อนทำรายการ', code: 'TOKEN_INVALID' });
  }

  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch (_) {
    return res.status(403).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่', code: 'TOKEN_INVALID' });
  }

  let projectId = null;
  let technicianId = user.technician_id || null;

  try {
    if (user.role === 'technician') {
      const dbUser = await queryOne('SELECT technician_id FROM users WHERE id = ?', [user.id]);
      technicianId = dbUser ? dbUser.technician_id : technicianId;
    } else {
      const rawProj = String(req.query.project_id || req.headers['x-project-id'] || '').trim();
      if (user.role === 'admin' && rawProj.toLowerCase() === 'all') {
        projectId = 'all';
      } else if (rawProj && !Number.isNaN(parseInt(rawProj, 10))) {
        const parsedId = parseInt(rawProj, 10);
        if (['staff', 'housekeeper'].includes(user.role)) {
          const allowed = await queryOne(
            'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ?',
            [user.id, parsedId]
          );
          projectId = allowed ? parsedId : null;
        } else {
          projectId = parsedId;
        }
      }
    }
  } catch (_) {}

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write(': connected\n\n');

  const client = { res, user, projectId, technicianId };
  sseClients.add(client);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {
      clearInterval(heartbeat);
      sseClients.delete(client);
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(client);
  });
});

// ============================================
// Product Media Cache Proxy (Online Storage + Local Disk Cache + ETag/304)
// ============================================
app.get('/api/media/products/:filename', async (req, res) => {
  try {
    const filename = path.basename(String(req.params.filename || ''));
    if (!filename || filename === '.' || filename === '..') {
      return res.status(400).json({ error: 'ชื่อไฟล์รูปภาพไม่ถูกต้อง' });
    }

    const uploadsDir = getUploadsProductsDir();
    const localPath = path.join(uploadsDir, filename);

    // On Cloud Host (e.g. Render Free), if not already in local container cache, redirect directly
    // to Supabase Public Storage CDN so images load in parallel with zero Render RAM/CPU pressure
    if (!fs.existsSync(localPath) && isCloudHosted()) {
      const publicUrl = getPublicImageUrl(filename);
      if (publicUrl && /^https?:\/\//i.test(publicUrl)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.redirect(302, publicUrl);
      }
    }

    const result = await getCachedOrFetchImage(filename, uploadsDir);
    if (!result.found) {
      return res.status(404).json({ error: 'ไม่พบรูปภาพสินค้า' });
    }

    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (result.contentType) {
      res.setHeader('Content-Type', result.contentType);
    }

    if (result.filePath && fs.existsSync(result.filePath)) {
      const resolvedPath = path.resolve(result.filePath);
      let size = result.size;
      let mtimeMs = result.mtimeMs;
      if (size === undefined || mtimeMs === undefined) {
        try {
          const st = fs.statSync(resolvedPath);
          size = st.size;
          mtimeMs = st.mtimeMs;
        } catch (_) {}
      }
      if (size !== undefined && mtimeMs !== undefined) {
        const etag = `W/"${size}-${Math.floor(mtimeMs)}"`;
        res.setHeader('ETag', etag);
        res.setHeader('Last-Modified', new Date(mtimeMs).toUTCString());
        if (req.headers['if-none-match'] === etag) {
          return res.status(304).end();
        }
      }
      return res.sendFile(resolvedPath);
    }

    if (result.buffer) {
      return res.send(result.buffer);
    }

    return res.status(404).json({ error: 'ไม่พบรูปภาพสินค้า' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ============================================
// System & Database Configuration API
// ============================================
app.get('/api/system/status', (req, res) => {
  try {
    res.json(getDbStatus());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/system/db-config', requireAdmin, (req, res) => {
  try {
    res.json(getSafeDbConfig());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/system/db-test', requireAdmin, async (req, res) => {
  try {
    const { databaseUrl, supabaseUrl, supabaseServiceKey, storageBucket } = req.body || {};
    const result = await testOnlineConfig({
      databaseUrl,
      supabaseUrl,
      supabaseServiceKey,
      storageBucket
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, dbOk: false, storageOk: false, error: err.message });
  }
});

app.post('/api/system/db-config', requireAdmin, async (req, res) => {
  try {
    const { mode, databaseUrl, supabaseUrl, supabaseServiceKey, storageBucket } = req.body || {};
    if (mode !== undefined && !['online', 'local'].includes(String(mode).trim().toLowerCase())) {
      return res.status(400).json({ ok: false, error: 'โหมดฐานข้อมูลไม่ถูกต้อง (ต้องเป็น online หรือ local)' });
    }

    const targetMode = mode !== undefined ? String(mode).trim().toLowerCase() : getSafeDbConfig().mode;
    if (targetMode === 'local' && isCloudHosted()) {
      return res.status(400).json({
        ok: false,
        error: 'ไม่สามารถสลับเป็นโหมด Local บน Cloud Host ได้ (ต้องใช้ Online Supabase เท่านั้น)',
        status: getDbStatus(),
        config: getSafeDbConfig()
      });
    }

    if (targetMode === 'online') {
      const testRes = await testOnlineConfig({
        databaseUrl,
        supabaseUrl,
        supabaseServiceKey,
        storageBucket
      });
      if (!testRes.ok) {
        return res.status(400).json({
          ok: false,
          error: `ไม่สามารถเชื่อมต่อฐานข้อมูลออนไลน์ได้: ${testRes.error || 'Unknown error'}`,
          status: getDbStatus(),
          config: getSafeDbConfig()
        });
      }
    }

    saveDbConfig({
      mode: targetMode,
      databaseUrl,
      supabaseUrl,
      supabaseServiceKey,
      storageBucket
    });

    const status = await reloadDb();
    dbReady = true;

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: null,
      action: 'UPDATE_DB_CONFIG',
      actionType: 'ระบบ',
      description: `เปลี่ยนการตั้งค่าฐานข้อมูลเป็นโหมด ${status.mode === 'online' ? 'Online (Supabase)' : 'Local (SQLite)'}`,
      details: { mode: status.mode, provider: status.provider, host: status.host, storageEnabled: status.storageEnabled },
      ip: getClientIp(req)
    });

    res.json({
      ok: true,
      status,
      config: getSafeDbConfig()
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err.message,
      status: getDbStatus(),
      config: getSafeDbConfig()
    });
  }
});

app.get('/api/system/storage-stats', requireAdmin, async (req, res) => {
  try {
    const sharedStats = await queryOne(
      'SELECT COUNT(*) as unique_count, COALESCE(SUM(file_size), 0) as total_bytes FROM shared_product_images'
    );
    const refStats = await queryOne(
      "SELECT COUNT(*) as total_refs, COUNT(DISTINCT image_url) as distinct_refs FROM products WHERE image_url IS NOT NULL AND TRIM(image_url) != ''"
    );

    const sharedCount = sharedStats ? Number(sharedStats.unique_count || 0) : 0;
    const distinctRefs = refStats ? Number(refStats.distinct_refs || 0) : 0;
    const uniqueImages = Math.max(sharedCount, distinctRefs);
    const totalProductImageRefs = refStats ? Number(refStats.total_refs || 0) : 0;
    const sharedReuseCount = Math.max(0, totalProductImageRefs - distinctRefs);
    const totalUniqueBytes = sharedStats ? Number(sharedStats.total_bytes || 0) : 0;
    const avgBytes = sharedCount > 0 ? Math.round(totalUniqueBytes / sharedCount) : 0;
    const estimatedSavedBytes = sharedReuseCount * avgBytes;

    res.json({
      uniqueImages,
      totalProductImageRefs,
      sharedReuseCount,
      totalUniqueBytes,
      estimatedSavedBytes
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Auth API
// ============================================
async function buildAuthPayload(user) {
  let allowedProjects = [];
  let defaultProjectId = null;
  let technician = null;

  if (user.role === 'admin') {
    allowedProjects = await queryAll(
      'SELECT * FROM projects WHERE is_active = 1 ORDER BY is_default DESC, id ASC'
    );
    defaultProjectId = allowedProjects.length > 0 ? Number(allowedProjects[0].id) : null;
  } else if (['staff', 'housekeeper'].includes(user.role)) {
    allowedProjects = await queryAll(
      `SELECT p.*
       FROM projects p
       JOIN user_projects up ON up.project_id = p.id
       WHERE up.user_id = ? AND p.is_active = 1
       ORDER BY p.is_default DESC, p.id ASC`,
      [user.id]
    );
    defaultProjectId = allowedProjects.length > 0 ? Number(allowedProjects[0].id) : null;
  } else if (user.role === 'technician' && user.technician_id) {
    technician = await queryOne(
      `SELECT t.*, p.code as project_code, p.name as project_name
       FROM technicians t
       LEFT JOIN projects p ON t.project_id = p.id
       WHERE t.id = ?`,
      [user.technician_id]
    );
  }

  const userPayload = {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    is_setup_complete: user.is_setup_complete,
    technician_id: user.technician_id || null
  };

  const token = jwt.sign(userPayload, JWT_SECRET, { expiresIn: '12h' });

  return {
    token,
    user: userPayload,
    allowed_projects: allowedProjects,
    default_project_id: defaultProjectId,
    technician
  };
}

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const user = await queryOne('SELECT * FROM users WHERE username = ?', [username]);
    
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    }
    
    if (!user.is_active) {
      return res.status(403).json({ error: 'บัญชีนี้ถูกระงับการใช้งาน' });
    }

    const authPayload = await buildAuthPayload(user);
    
    await logActivity({
      userId: user.id,
      username: user.username,
      projectId: authPayload.default_project_id || (authPayload.technician ? authPayload.technician.project_id : null),
      action: 'LOGIN',
      actionType: 'เข้าสู่ระบบ',
      description: `ผู้ใช้ ${user.name || user.username} เข้าสู่ระบบสำเร็จ`,
      details: { role: user.role },
      ip: getClientIp(req)
    });

    res.json(authPayload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const { username } = req.body;
    const user = await queryOne('SELECT security_question FROM users WHERE username = ?', [username]);
    
    if (!user) {
      return res.status(404).json({ error: 'ไม่พบชื่อผู้ใช้งานนี้ในระบบ' });
    }
    
    if (!user.security_question) {
      return res.status(400).json({ error: 'บัญชีนี้ยังไม่ได้ตั้งคำถามรักษาความปลอดภัย กรุณาติดต่อแอดมิน' });
    }

    res.json({ security_question: user.security_question });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { username, security_answer, new_password } = req.body;
    const user = await queryOne('SELECT * FROM users WHERE username = ?', [username]);
    
    if (!user) {
      return res.status(404).json({ error: 'ไม่พบชื่อผู้ใช้งานนี้ในระบบ' });
    }
    
    if (!user.security_answer || user.security_answer !== security_answer.trim()) {
      return res.status(401).json({ error: 'คำตอบไม่ถูกต้อง' });
    }

    if (!new_password || new_password.length < 6) {
      return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    }

    const hash = bcrypt.hashSync(new_password, 10);
    await runSql('UPDATE users SET password_hash = ? WHERE id = ?', [hash, user.id]);
    
    await logActivity({
      userId: user.id,
      username: user.username,
      projectId: null,
      action: 'RESET_PASSWORD',
      actionType: 'ความปลอดภัย',
      description: `รีเซ็ตรหัสผ่านผู้ใช้ ${user.username} สำเร็จผ่านคำถามความปลอดภัย`,
      ip: getClientIp(req)
    });

    res.json({ message: 'เปลี่ยนรหัสผ่านสำเร็จ' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/setup', async (req, res) => {
  try {
    const { name, security_question, security_answer, new_password } = req.body;
    
    if (!name || !security_question || !security_answer || !new_password) {
      return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบถ้วน' });
    }
    
    if (new_password.length < 6) {
      return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    }

    const hash = bcrypt.hashSync(new_password, 10);
    await runSql(
      'UPDATE users SET name = ?, security_question = ?, security_answer = ?, password_hash = ?, is_setup_complete = 1 WHERE id = ?',
      [name, security_question, security_answer, hash, req.user.id]
    );
    
    const updated = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id]);
    const authPayload = await buildAuthPayload(updated);
    
    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: authPayload.default_project_id || (authPayload.technician ? authPayload.technician.project_id : null),
      action: 'SETUP_PROFILE',
      actionType: 'ความปลอดภัย',
      description: `ผู้ใช้ ${req.user.username} ตั้งค่าบัญชีและเปิดใช้งานระบบสำเร็จ (${name})`,
      details: { name },
      ip: getClientIp(req)
    });

    res.json({ message: 'ตั้งค่าบัญชีสำเร็จ', ...authPayload });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Projects API (Multi-Project Isolation)
// ============================================
app.get('/api/projects/my', requireHousekeepingRole, async (req, res) => {
  try {
    let projects = [];
    if (req.user.role === 'admin') {
      projects = await queryAll('SELECT * FROM projects WHERE is_active = 1 ORDER BY is_default DESC, id ASC');
    } else {
      projects = await queryAll(
        `SELECT p.*
         FROM projects p
         JOIN user_projects up ON up.project_id = p.id
         WHERE up.user_id = ? AND p.is_active = 1
         ORDER BY p.is_default DESC, p.id ASC`,
        [req.user.id]
      );
    }
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects', requireAdmin, async (req, res) => {
  try {
    const projects = await queryAll(
      `SELECT p.*,
        (SELECT COUNT(*) FROM products pr WHERE pr.project_id = p.id AND pr.is_active = 1) as product_count,
        (SELECT COUNT(*) FROM technicians t WHERE t.project_id = p.id AND t.is_active = 1) as technician_count,
        (SELECT COUNT(*) FROM withdrawals w WHERE w.project_id = p.id) as withdrawal_count,
        (SELECT COUNT(*) FROM user_projects up WHERE up.project_id = p.id) as staff_count
       FROM projects p
       ORDER BY p.is_default DESC, p.id ASC`
    );
    res.json(projects);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects', requireAdmin, async (req, res) => {
  try {
    const { code, name, description = '', clone_from_project_id } = req.body || {};
    const cleanCode = String(code || '').trim().toUpperCase();
    const cleanName = String(name || '').trim();

    if (!cleanCode || !cleanName) {
      return res.status(400).json({ error: 'กรุณาระบุรหัสโครงการและชื่อโครงการ' });
    }

    const dup = await queryOne('SELECT id FROM projects WHERE LOWER(code) = LOWER(?)', [cleanCode]);
    if (dup) {
      return res.status(409).json({ error: `รหัสโครงการ "${cleanCode}" มีอยู่ในระบบแล้ว` });
    }

    const cloneSourceId = clone_from_project_id ? parseInt(clone_from_project_id, 10) : null;
    if (cloneSourceId) {
      const srcProj = await queryOne('SELECT id FROM projects WHERE id = ?', [cloneSourceId]);
      if (!srcProj) {
        return res.status(404).json({ error: 'ไม่พบโครงการต้นทางที่เลือกสำหรับคัดลอกสินค้า' });
      }
    }

    const { project, clonedProducts } = await runTransaction(async ({ queryAll: txQueryAll, queryOne: txQueryOne, runSql: txRunSql }) => {
      const ins = await txRunSql(
        'INSERT INTO projects (code, name, description, is_active, is_default) VALUES (?, ?, ?, ?, ?)',
        [cleanCode, cleanName, String(description || '').trim(), 1, 0]
      );
      const newProjectId = ins.lastId;
      let cloned = 0;

      if (cloneSourceId) {
        const srcProducts = await txQueryAll(
          'SELECT code, barcode, name, unit, category, min_stock, image_url, is_active FROM products WHERE project_id = ? AND is_active = 1',
          [cloneSourceId]
        );
        for (const p of srcProducts) {
          await txRunSql(
            `INSERT INTO products (project_id, code, barcode, name, quantity, unit, category, min_stock, image_url, is_active)
             VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
            [newProjectId, p.code, p.barcode || null, p.name, p.unit || '', p.category || 'อื่นๆ', p.min_stock || 0, p.image_url || null, p.is_active ? 1 : 0]
          );
          cloned++;
        }
      }

      const created = await txQueryOne('SELECT * FROM projects WHERE id = ?', [newProjectId]);
      return { project: created, clonedProducts: cloned };
    });

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: project.id,
      action: 'CREATE_PROJECT',
      actionType: 'โครงการ',
      description: `สร้างโครงการใหม่: [${project.code}] ${project.name}` + (clonedProducts > 0 ? ` (คัดลอกรายการสินค้า ${clonedProducts} รายการ)` : ''),
      details: { project, clone_from_project_id: cloneSourceId, clonedProducts },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'project_changed', projectId: null, meta: { action: 'create', id: project.id } });
    res.status(201).json({ ...project, cloned_products: clonedProducts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/projects/:id', requireAdmin, async (req, res) => {
  try {
    const projectId = parseInt(req.params.id, 10);
    const { code, name, description, is_active } = req.body || {};

    const existing = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId]);
    if (!existing) {
      return res.status(404).json({ error: 'ไม่พบโครงการที่ระบุ' });
    }

    const nextCode = code !== undefined ? String(code).trim().toUpperCase() : existing.code;
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextDesc = description !== undefined ? String(description).trim() : existing.description;
    const nextActive = is_active !== undefined ? (is_active === true || is_active === 1 || is_active === '1' || is_active === 'true' ? 1 : 0) : (existing.is_active ? 1 : 0);

    if (!nextCode || !nextName) {
      return res.status(400).json({ error: 'รหัสโครงการและชื่อโครงการต้องไม่ว่าง' });
    }

    if (existing.is_default && !nextActive) {
      return res.status(400).json({ error: 'ไม่สามารถปิดใช้งานโครงการหลัก (Default Project) ได้' });
    }

    const dup = await queryOne('SELECT id FROM projects WHERE LOWER(code) = LOWER(?) AND id != ?', [nextCode, projectId]);
    if (dup) {
      return res.status(409).json({ error: `รหัสโครงการ "${nextCode}" ถูกใช้งานแล้ว` });
    }

    await runSql(
      'UPDATE projects SET code = ?, name = ?, description = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [nextCode, nextName, nextDesc, nextActive, projectId]
    );

    const updated = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId,
      action: 'UPDATE_PROJECT',
      actionType: 'โครงการ',
      description: `แก้ไขโครงการ: [${updated.code}] ${updated.name} (สถานะ: ${updated.is_active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'})`,
      details: { before: existing, after: updated },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'project_changed', projectId: null, meta: { action: 'update', id: projectId } });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects/:id/sync-images', requireAdmin, async (req, res) => {
  try {
    const projectId = parseInt(req.params.id, 10);
    const project = await queryOne('SELECT * FROM projects WHERE id = ?', [projectId]);
    if (!project) {
      return res.status(404).json({ error: 'ไม่พบโครงการที่ระบุ' });
    }

    const statsRow = await queryOne(
      `SELECT
         COUNT(*) as total,
         COALESCE(SUM(CASE WHEN image_url IS NOT NULL AND TRIM(image_url) != '' THEN 1 ELSE 0 END), 0) as with_image
       FROM products
       WHERE project_id = ?`,
      [projectId]
    );
    const totalProducts = statsRow ? Number(statsRow.total || 0) : 0;
    const alreadyWithImage = statsRow ? Number(statsRow.with_image || 0) : 0;

    if (totalProducts === 0) {
      return res.json({
        ok: true,
        project_id: projectId,
        totalProducts: 0,
        alreadyWithImage: 0,
        checked: 0,
        updated: 0,
        toastType: 'warning',
        message: `โครงการ "${project.name}" ยังไม่มีรายการสินค้า (0 รายการ) — กรุณานำเข้า CSV หรือคัดลอกสินค้าจากคลังกลางก่อน`
      });
    }

    const missing = await queryAll(
      "SELECT id, code, name FROM products WHERE project_id = ? AND (image_url IS NULL OR TRIM(image_url) = '')",
      [projectId]
    );

    let updatedCount = 0;
    for (const p of missing) {
      const match = await findSharedImageForProduct({
        code: p.code,
        name: p.name,
        excludeProjectId: projectId,
        queryOne
      });
      if (match && match.image_url) {
        await runSql(
          'UPDATE products SET image_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [match.image_url, p.id]
        );
        updatedCount++;
      }
    }

    const totalWithImageNow = alreadyWithImage + updatedCount;
    const remainingWithoutImage = Math.max(0, totalProducts - totalWithImageNow);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId,
      action: 'SYNC_PROJECT_IMAGES',
      actionType: 'โครงการ',
      description: `ซิงค์ภาพสินค้าจากคลังกลางให้โครงการ [${project.code}] ${project.name}: จับคู่เพิ่ม ${updatedCount}/${missing.length} รายการ (มีภาพรวม ${totalWithImageNow}/${totalProducts})`,
      details: { totalProducts, alreadyWithImage, checked: missing.length, updated: updatedCount, totalWithImageNow },
      ip: getClientIp(req)
    });

    if (updatedCount > 0) {
      broadcastRealtimeEvent({ type: 'product_changed', projectId, meta: { action: 'sync_images', updated: updatedCount } });
    }

    const message = updatedCount > 0
      ? `ซิงค์ภาพกลางสำเร็จ! เชื่อมภาพเพิ่ม ${updatedCount} รายการ (มีภาพแล้ว ${totalWithImageNow}/${totalProducts} รายการ)`
      : `โครงการนี้เชื่อมภาพกลางครบแล้ว ${totalWithImageNow}/${totalProducts} รายการ` +
        (remainingWithoutImage > 0 ? ` (อีก ${remainingWithoutImage} รายการยังไม่มีภาพต้นฉบับในคลังกลาง)` : '');

    res.json({
      ok: true,
      project_id: projectId,
      totalProducts,
      alreadyWithImage,
      totalWithImageNow,
      checked: missing.length,
      updated: updatedCount,
      toastType: updatedCount > 0 ? 'success' : 'info',
      message
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ============================================
// Products API & Image Upload
// ============================================

const multer = require('multer');

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const dir = getUploadsProductsDir();
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    cb(null, dir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const ext = path.extname(file.originalname);
    cb(null, 'prod-' + uniqueSuffix + ext);
  }
});
const upload = multer({ 
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 } // 5MB limit
});

const uploadCsv = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB CSV limit
});

// ============================================
// CSV Helpers (Excel UTF-8 BOM & Windows-874)
// ============================================
function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function decodeCsvBuffer(buffer) {
  // Strip UTF-8 BOM if present
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return { text: buffer.slice(3).toString('utf8'), encoding: 'UTF-8 (BOM)' };
  }
  // Try strict UTF-8 first
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return { text, encoding: 'UTF-8' };
  } catch (_) {
    // Fallback to Windows-874 (Thai Excel default CSV encoding)
    try {
      const text = new TextDecoder('windows-874').decode(buffer);
      return { text, encoding: 'Windows-874 (Thai Excel)' };
    } catch (__) {
      return { text: buffer.toString('utf8'), encoding: 'UTF-8' };
    }
  }
}

function detectCsvDelimiter(firstLine) {
  let inQuotes = false;
  const counts = { ',': 0, ';': 0, '\t': 0 };
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && counts[ch] !== undefined) {
      counts[ch]++;
    }
  }
  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
  if (counts[';'] > counts[',']) return ';';
  return ',';
}

function parseCsvText(text) {
  const cleanText = text.replace(/^\uFEFF/, '');
  const firstLineBreak = cleanText.search(/\r?\n/);
  const firstLine = firstLineBreak === -1 ? cleanText : cleanText.slice(0, firstLineBreak);
  const delimiter = detectCsvDelimiter(firstLine);

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (cleanText[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Filter completely blank lines
  const nonEmpty = rows.filter(r => r.some(cell => String(cell || '').trim() !== ''));
  return { rows: nonEmpty, delimiter };
}

function mapCsvHeaderToField(headerRaw) {
  const h = String(headerRaw || '').trim().toLowerCase().replace(/[\s_\-]+/g, '');
  if (['code', 'productcode', 'sku', 'รหัสสินค้า', 'รหัส'].includes(h)) return 'code';
  if (['barcode', 'ean', 'ean13', 'upc', 'gtin', 'บาร์โค้ด', 'บาร์โค้ดสินค้า', 'รหัสบาร์โค้ด'].includes(h)) return 'barcode';
  if (['name', 'productname', 'title', 'item', 'description', 'ชื่อสินค้า', 'ชื่อ', 'รายการสินค้า', 'รายการ'].includes(h)) return 'name';
  if (['quantity', 'qty', 'stock', 'amount', 'จำนวน', 'คงเหลือ', 'จำนวนคงเหลือ', 'สต็อก', 'สต๊อก'].includes(h)) return 'quantity';
  if (['unit', 'uom', 'หน่วย', 'หน่วยนับ'].includes(h)) return 'unit';
  if (['category', 'cat', 'group', 'type', 'หมวดหมู่', 'หมวด', 'ประเภท'].includes(h)) return 'category';
  if (['minstock', 'minqty', 'reorder', 'reorderlevel', 'สต็อกขั้นต่ำ', 'สต๊อกขั้นต่ำ', 'ขั้นต่ำ', 'จุดสั่งซื้อ'].includes(h)) return 'min_stock';
  if (['isactive', 'active', 'status', 'สถานะ', 'ใช้งาน'].includes(h)) return 'is_active';
  return null;
}

function parseActiveFlag(val) {
  if (val === undefined || val === null || String(val).trim() === '') return 1;
  const s = String(val).trim().toLowerCase();
  if (['0', 'false', 'no', 'n', 'inactive', 'disabled', 'ยกเลิก', 'ปิด', 'ไม่ใช้งาน'].includes(s)) return 0;
  return 1;
}

function parseProductsFromCsvBuffer(buffer) {
  const { text, encoding } = decodeCsvBuffer(buffer);
  const { rows, delimiter } = parseCsvText(text);

  if (rows.length < 2) {
    return {
      error: 'ไฟล์ CSV ไม่มีข้อมูล หรือมีเฉพาะหัวตาราง (ต้องมีอย่างน้อย 1 แถวข้อมูล)',
      encoding,
      delimiter
    };
  }

  const rawHeaders = rows[0].map(h => String(h || '').trim());
  const colIndex = {};
  const mappedHeaders = {};

  rawHeaders.forEach((h, idx) => {
    const field = mapCsvHeaderToField(h);
    if (field && colIndex[field] === undefined) {
      colIndex[field] = idx;
      mappedHeaders[field] = h;
    }
  });

  if (colIndex.code === undefined || colIndex.name === undefined) {
    return {
      error: `ไม่พบคอลัมน์ที่จำเป็น (ต้องมีคอลัมน์ "code/รหัสสินค้า" และ "name/ชื่อสินค้า") — คอลัมน์ที่พบ: ${rawHeaders.join(', ')}`,
      encoding,
      delimiter
    };
  }

  const itemsByCode = new Map();
  const errors = [];
  let duplicateInFile = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const lineNum = i + 1;
    const code = String(r[colIndex.code] || '').trim();
    const name = String(r[colIndex.name] || '').trim();

    if (!code && !name) continue;
    if (!code) {
      errors.push(`แถวที่ ${lineNum}: ไม่มีรหัสสินค้า (code)`);
      continue;
    }
    if (!name) {
      errors.push(`แถวที่ ${lineNum} [${code}]: ไม่มีชื่อสินค้า (name)`);
      continue;
    }

    const rawQty = colIndex.quantity !== undefined ? String(r[colIndex.quantity] || '').replace(/,/g, '').trim() : '0';
    const qtyNum = rawQty === '' ? 0 : Number(rawQty);
    if (Number.isNaN(qtyNum) || qtyNum < 0) {
      errors.push(`แถวที่ ${lineNum} [${code}]: จำนวนสินค้าไม่ถูกต้อง ("${rawQty}")`);
      continue;
    }

    const rawMin = colIndex.min_stock !== undefined ? String(r[colIndex.min_stock] || '').replace(/,/g, '').trim() : '0';
    const minNum = rawMin === '' ? 0 : Number(rawMin);
    if (Number.isNaN(minNum) || minNum < 0) {
      errors.push(`แถวที่ ${lineNum} [${code}]: สต็อกขั้นต่ำไม่ถูกต้อง ("${rawMin}")`);
      continue;
    }

    const barcode = colIndex.barcode !== undefined ? (String(r[colIndex.barcode] || '').trim() || null) : null;
    const unit = colIndex.unit !== undefined ? String(r[colIndex.unit] || '').trim() : '';
    const category = colIndex.category !== undefined ? (String(r[colIndex.category] || '').trim() || 'อื่นๆ') : 'อื่นๆ';
    const is_active = colIndex.is_active !== undefined ? parseActiveFlag(r[colIndex.is_active]) : 1;

    if (itemsByCode.has(code)) {
      duplicateInFile++;
    }

    itemsByCode.set(code, {
      code,
      barcode,
      name,
      quantity: Math.floor(qtyNum),
      unit,
      category,
      min_stock: Math.floor(minNum),
      is_active
    });
  }

  return {
    encoding,
    delimiter: delimiter === '\t' ? 'TAB' : delimiter,
    mappedHeaders,
    totalRows: rows.length - 1,
    items: Array.from(itemsByCode.values()),
    duplicateInFile,
    errors
  };
}

// GET /api/products — List all products with optional search (project-scoped)
app.get('/api/products', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { search, category, active, page = 1, limit = 50, sort = 'code', order = 'ASC' } = req.query;
    
    let sql = 'SELECT * FROM products WHERE project_id = ?';
    const params = [req.projectId];

    if (search) {
      sql += ' AND (code LIKE ? OR barcode LIKE ? OR name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (category) {
      sql += ' AND category = ?';
      params.push(category);
    }

    if (active !== undefined && active !== '') {
      if (active === 'instock') {
        sql += ' AND is_active = 1 AND quantity > 0';
      } else if (active === 'lowstock') {
        sql += ' AND is_active = 1 AND quantity > 0 AND quantity <= min_stock AND min_stock > 0';
      } else if (active === 'outstock') {
        sql += ' AND is_active = 1 AND quantity <= 0';
      } else {
        sql += ' AND is_active = ?';
        params.push(parseInt(active, 10));
      }
    }

    // Count total
    const countSql = sql.replace('SELECT *', 'SELECT COUNT(*) as total');
    const total = await queryOne(countSql, params);

    // Sort & pagination
    const allowedSorts = ['code', 'name', 'quantity', 'category', 'updated_at'];
    const sortCol = allowedSorts.includes(sort) ? sort : 'code';
    const sortOrder = order.toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    sql += ` ORDER BY ${sortCol} ${sortOrder}`;

    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    sql += ` LIMIT ? OFFSET ?`;
    params.push(parseInt(limit, 10), offset);

    const products = await queryAll(sql, params);
    await resolveSharedImagesForProducts(products, { queryAll });

    res.json({
      data: products,
      total: total ? Number(total.total) : 0,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
      totalPages: Math.ceil((total ? Number(total.total) : 0) / parseInt(limit, 10))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/products/categories — Get all categories (project-scoped)
app.get('/api/products/categories', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const categories = await queryAll(
      `SELECT category, COUNT(*) as count 
       FROM products WHERE project_id = ? AND is_active = 1 
       GROUP BY category ORDER BY count DESC`,
      [req.projectId]
    );
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/products/shared-image-preview — Live shared image match preview for Add/Edit Product
app.get('/api/products/shared-image-preview', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const code = String(req.query.code || '').trim();
    const name = String(req.query.name || '').trim();
    if (!code && !name) {
      return res.json({ found: false, image_url: null, matchedBy: null });
    }
    const match = await findSharedImageForProduct({
      code,
      name,
      excludeProjectId: req.projectId,
      queryOne
    });
    res.json({
      found: Boolean(match && match.image_url),
      image_url: match ? match.image_url : null,
      matchedBy: match ? match.matchedBy : null
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/products/lookup/:code — Lookup by product code OR real product barcode (project-scoped)
app.get('/api/products/lookup/:code', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const q = String(req.params.code || '').trim();
    const product = await queryOne(
      'SELECT * FROM products WHERE project_id = ? AND (code = ? OR barcode = ? OR LOWER(code) = LOWER(?) OR LOWER(barcode) = LOWER(?))',
      [req.projectId, q, q, q, q]
    );
    if (!product) {
      return res.status(404).json({ error: 'ไม่พบสินค้ารหัสหรือบาร์โค้ด ' + q });
    }
    await resolveSharedImagesForProducts([product], { queryAll });
    res.json(product);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/products/template/csv — Download empty CSV template for Excel
app.get('/api/products/template/csv', requireWarehouseRole, (req, res) => {
  try {
    const header = ['code', 'barcode', 'name', 'quantity', 'unit', 'category', 'min_stock', 'is_active'];
    const samples = [
      ['P001', '8851234567890', 'สายไฟ VAF 2x2.5 ยาว 100 ม.', 25, 'ม้วน', 'ไฟฟ้า', 5, 1],
      ['P002', '097855079411', 'เมาส์ไร้สาย Logitech M185', 12, 'ตัว', 'ไอที', 3, 1],
      ['P003', '', 'เทปพันสายไฟ 3M สีดำ', 50, 'ม้วน', 'ไฟฟ้า', 10, 1]
    ];
    const lines = [
      header.map(escapeCsvCell).join(','),
      ...samples.map(r => r.map(escapeCsvCell).join(','))
    ];
    const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="products-template.csv"');
    res.send(csvContent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/products/export/csv — Export products to Excel-friendly UTF-8 BOM CSV (project-scoped)
app.get('/api/products/export/csv', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { search, category, active } = req.query;
    let sql = 'SELECT code, barcode, name, quantity, unit, category, min_stock, is_active FROM products WHERE project_id = ?';
    const params = [req.projectId];

    if (search) {
      sql += ' AND (code LIKE ? OR barcode LIKE ? OR name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (category) {
      sql += ' AND category = ?';
      params.push(category);
    }
    if (active !== undefined && active !== '') {
      if (active === 'instock') {
        sql += ' AND is_active = 1 AND quantity > 0';
      } else if (active === 'lowstock') {
        sql += ' AND is_active = 1 AND quantity > 0 AND quantity <= min_stock AND min_stock > 0';
      } else if (active === 'outstock') {
        sql += ' AND is_active = 1 AND quantity <= 0';
      } else {
        sql += ' AND is_active = ?';
        params.push(parseInt(active, 10));
      }
    }

    sql += ' ORDER BY code ASC';
    const products = await queryAll(sql, params);

    const header = ['code', 'barcode', 'name', 'quantity', 'unit', 'category', 'min_stock', 'is_active'];
    const lines = [
      header.join(','),
      ...products.map(p => [
        p.code,
        p.barcode || '',
        p.name,
        p.quantity ?? 0,
        p.unit || '',
        p.category || 'อื่นๆ',
        p.min_stock ?? 0,
        p.is_active === undefined || p.is_active === null ? 1 : (p.is_active ? 1 : 0)
      ].map(escapeCsvCell).join(','))
    ];

    const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const dateStamp = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    const safeProjectCode = String((req.project && req.project.code) || 'MAIN').replace(/[^A-Za-z0-9_-]/g, '_');
    const filename = `products-${safeProjectCode}-${dateStamp}.csv`;

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'EXPORT_PRODUCTS_CSV',
      actionType: 'สินค้า',
      description: `ส่งออกรายการสินค้าเป็นไฟล์ CSV จำนวน ${products.length} รายการ (โครงการ ${req.project.name})`,
      details: { count: products.length, project: req.project.code, category: category || 'ทั้งหมด', active: active || 'ทั้งหมด' },
      ip: getClientIp(req)
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/products/import/csv — Preview or Import products from CSV (project-scoped + shared image auto-match)
app.post('/api/products/import/csv', requireWarehouseRole, resolveProjectContext(), uploadCsv.single('file'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: 'กรุณาเลือกไฟล์ CSV ที่ต้องการนำเข้า' });
    }

    const mode = ['upsert', 'append', 'replace'].includes(req.body.mode) ? req.body.mode : 'upsert';
    const isPreview = req.query.preview === 'true' || req.body.preview === 'true';

    if (mode === 'replace' && (!req.user || req.user.role !== 'admin')) {
      return res.status(403).json({ error: 'โหมดแทนที่สินค้าทั้งหมด (Replace All) อนุญาตเฉพาะผู้ดูแลระบบ (Admin) เท่านั้น', code: 'ADMIN_ONLY' });
    }

    const parsed = parseProductsFromCsvBuffer(req.file.buffer);
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error, encoding: parsed.encoding });
    }

    if (parsed.items.length === 0) {
      return res.status(400).json({
        error: 'ไม่พบแถวสินค้าที่ถูกต้องสำหรับนำเข้า',
        errors: parsed.errors.slice(0, 20)
      });
    }

    const existingRows = await queryAll('SELECT id, code, image_url FROM products WHERE project_id = ?', [req.projectId]);
    const existingByCode = new Map(existingRows.map(r => [r.code, r]));

    let willInsert = 0;
    let willUpdate = 0;
    let willSkip = 0;

    for (const item of parsed.items) {
      const exists = existingByCode.has(item.code);
      if (mode === 'replace') {
        willInsert++;
      } else if (exists) {
        if (mode === 'upsert') willUpdate++;
        else willSkip++;
      } else {
        willInsert++;
      }
    }

    if (isPreview) {
      return res.json({
        preview: true,
        mode,
        project: { id: req.project.id, code: req.project.code, name: req.project.name },
        encoding: parsed.encoding,
        delimiter: parsed.delimiter,
        mappedHeaders: parsed.mappedHeaders,
        totalRows: parsed.totalRows,
        validCount: parsed.items.length,
        duplicateInFile: parsed.duplicateInFile,
        existingTotal: existingRows.length,
        willInsert,
        willUpdate,
        willSkip,
        willDelete: mode === 'replace' ? existingRows.length : 0,
        errors: parsed.errors.slice(0, 30),
        totalErrors: parsed.errors.length,
        sample: parsed.items.slice(0, 12)
      });
    }

    // Pre-match shared images for items that will be inserted or lack images
    const sharedImageByCode = new Map();
    for (const item of parsed.items) {
      const existing = mode !== 'replace' ? existingByCode.get(item.code) : null;
      const needsImage = !existing || !existing.image_url;
      if (needsImage) {
        const match = await findSharedImageForProduct({
          code: item.code,
          name: item.name,
          excludeProjectId: req.projectId,
          queryOne
        });
        if (match && match.image_url) {
          sharedImageByCode.set(item.code, match.image_url);
        }
      }
    }

    // Execute atomic bulk import inside a single transaction (scoped strictly to req.projectId)
    const stats = await runTransaction(async ({ exec }) => {
      let inserted = 0;
      let updated = 0;
      let skipped = 0;
      let deleted = 0;
      let matchedImages = 0;

      if (mode === 'replace') {
        deleted = existingRows.length;
        await exec('DELETE FROM products WHERE project_id = ?', [req.projectId]);
      }

      for (const item of parsed.items) {
        const existing = mode !== 'replace' ? existingByCode.get(item.code) : null;
        const sharedUrl = sharedImageByCode.get(item.code) || null;

        if (existing) {
          if (mode === 'upsert') {
            const nextImg = existing.image_url || sharedUrl;
            if (!existing.image_url && sharedUrl) matchedImages++;
            await exec(
              `UPDATE products
               SET barcode = COALESCE(?, barcode), name = ?, quantity = ?, unit = ?, category = ?, min_stock = ?, is_active = ?, image_url = COALESCE(image_url, ?), updated_at = CURRENT_TIMESTAMP
               WHERE project_id = ? AND code = ?`,
              [item.barcode, item.name, item.quantity, item.unit, item.category, item.min_stock, item.is_active, nextImg, req.projectId, item.code]
            );
            updated++;
          } else {
            skipped++;
          }
        } else {
          if (sharedUrl) matchedImages++;
          await exec(
            `INSERT INTO products (project_id, code, barcode, name, quantity, unit, category, min_stock, image_url, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.projectId, item.code, item.barcode, item.name, item.quantity, item.unit, item.category, item.min_stock, sharedUrl, item.is_active]
          );
          inserted++;
        }
      }

      return { inserted, updated, skipped, deleted, matchedImages };
    });

    const modeLabels = {
      upsert: 'เพิ่มใหม่และอัปเดตสินค้าเดิม',
      append: 'เพิ่มเฉพาะสินค้าใหม่',
      replace: 'แทนที่สินค้าทั้งหมด'
    };

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'IMPORT_PRODUCTS_CSV',
      actionType: 'สินค้า',
      description: `นำเข้าสินค้าจาก CSV (${modeLabels[mode]}) โครงการ ${req.project.name}: เพิ่มใหม่ ${stats.inserted}, อัปเดต ${stats.updated}, ข้าม ${stats.skipped}` +
        (stats.matchedImages ? `, เชื่อมภาพกลาง ${stats.matchedImages}` : '') +
        (stats.deleted ? `, ลบเดิม ${stats.deleted}` : ''),
      details: {
        filename: req.file.originalname,
        project: req.project.code,
        encoding: parsed.encoding,
        mode,
        ...stats,
        totalErrors: parsed.errors.length
      },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'product_changed', projectId: req.projectId, meta: { action: 'csv_import', ...stats } });

    res.json({
      message: `นำเข้าสินค้าสำเร็จ! เพิ่มใหม่ ${stats.inserted} รายการ` +
        (stats.updated ? `, อัปเดต ${stats.updated} รายการ` : '') +
        (stats.skipped ? `, ข้ามที่ซ้ำ ${stats.skipped} รายการ` : '') +
        (stats.matchedImages ? `, เชื่อมภาพกลางอัตโนมัติ ${stats.matchedImages} รูป` : '') +
        (stats.deleted ? ` (แทนที่ข้อมูลเดิม ${stats.deleted} รายการ)` : ''),
      mode,
      encoding: parsed.encoding,
      ...stats,
      errors: parsed.errors.slice(0, 30),
      totalErrors: parsed.errors.length
    });
  } catch (err) {
    res.status(500).json({ error: 'นำเข้า CSV ไม่สำเร็จ: ' + err.message });
  }
});

// GET /api/products/:id — Get single product (project-scoped)
app.get('/api/products/:id', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const product = await queryOne('SELECT * FROM products WHERE id = ? AND project_id = ?', [parseInt(req.params.id, 10), req.projectId]);
    if (!product) {
      return res.status(404).json({ error: 'ไม่พบสินค้า' });
    }
    await resolveSharedImagesForProducts([product], { queryAll });
    res.json(product);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/products — Add new product (project-scoped + shared image dedup/auto-match)
app.post('/api/products', requireWarehouseRole, resolveProjectContext(), upload.single('image'), async (req, res) => {
  try {
    const { code, barcode, name, quantity = 0, unit, category, min_stock = 0 } = req.body;
    const cleanCode = String(code || '').trim();
    const cleanBarcode = barcode !== undefined && String(barcode).trim() !== '' ? String(barcode).trim() : null;
    const parsedQty = quantity !== undefined && String(quantity).trim() !== '' ? parseInt(quantity, 10) : 0;
    const parsedMinStock = min_stock !== undefined && String(min_stock).trim() !== '' ? parseInt(min_stock, 10) : 0;

    if (!cleanCode || !name) {
      return res.status(400).json({ error: 'ต้องระบุรหัสและชื่อสินค้า' });
    }

    const existing = await queryOne('SELECT id FROM products WHERE project_id = ? AND code = ?', [req.projectId, cleanCode]);
    if (existing) {
      return res.status(409).json({ error: 'รหัสสินค้า ' + cleanCode + ' มีอยู่แล้วในโครงการนี้' });
    }

    if (cleanBarcode) {
      const dupBarcode = await queryOne('SELECT code, name FROM products WHERE project_id = ? AND barcode = ?', [req.projectId, cleanBarcode]);
      if (dupBarcode) {
        return res.status(409).json({ error: `บาร์โค้ด ${cleanBarcode} ถูกใช้งานแล้วโดยสินค้า [${dupBarcode.code}] ${dupBarcode.name}` });
      }
    }

    let image_url = null;
    if (req.file) {
      const uploadRes = await uploadOrReuseProductImage({
        filePath: req.file.path,
        filename: req.file.filename,
        mimeType: req.file.mimetype,
        code: cleanCode,
        name,
        queryOne,
        runSql
      });
      image_url = uploadRes.mediaUrl || uploadRes.image_url || ('/uploads/products/' + req.file.filename);
    } else {
      const sharedMatch = await findSharedImageForProduct({
        code: cleanCode,
        name,
        excludeProjectId: req.projectId,
        queryOne
      });
      if (sharedMatch && sharedMatch.image_url) {
        image_url = sharedMatch.image_url;
      }
    }

    const result = await runSql(
      `INSERT INTO products (project_id, code, barcode, name, quantity, unit, category, min_stock, image_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.projectId, cleanCode, cleanBarcode, name, Number.isNaN(parsedQty) ? 0 : parsedQty, unit || '', category || 'อื่นๆ', Number.isNaN(parsedMinStock) ? 0 : parsedMinStock, image_url]
    );
    
    const product = await queryOne('SELECT * FROM products WHERE id = ?', [result.lastId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'CREATE_PRODUCT',
      actionType: 'สินค้า',
      description: `เพิ่มสินค้าใหม่: [${cleanCode}] ${name}${cleanBarcode ? ` (บาร์โค้ด: ${cleanBarcode})` : ''} (จำนวน: ${parsedQty} ${unit || ''})`,
      details: { code: cleanCode, barcode: cleanBarcode, name, quantity: parsedQty, unit, category, min_stock: parsedMinStock, image_url },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'product_changed', projectId: req.projectId, meta: { action: 'create', id: product.id } });
    res.status(201).json(product);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/products/:id — Update product (project-scoped + shared image dedup + safe cleanup)
app.put('/api/products/:id', requireWarehouseRole, resolveProjectContext(), upload.single('image'), async (req, res) => {
  try {
    const { barcode, name, quantity, unit, category, min_stock, is_active, remove_image } = req.body;
    const productId = parseInt(req.params.id, 10);
    const product = await queryOne('SELECT * FROM products WHERE id = ? AND project_id = ?', [productId, req.projectId]);
    if (!product) {
      return res.status(404).json({ error: 'ไม่พบสินค้า' });
    }

    let nextBarcode = product.barcode;
    if (barcode !== undefined) {
      nextBarcode = String(barcode).trim() !== '' ? String(barcode).trim() : null;
      if (nextBarcode) {
        const dupBarcode = await queryOne('SELECT id, code, name FROM products WHERE project_id = ? AND barcode = ? AND id != ?', [req.projectId, nextBarcode, productId]);
        if (dupBarcode) {
          return res.status(409).json({ error: `บาร์โค้ด ${nextBarcode} ถูกใช้งานแล้วโดยสินค้า [${dupBarcode.code}] ${dupBarcode.name}` });
        }
      }
    }

    const oldImageUrl = product.image_url;
    let image_url = product.image_url;
    
    if (remove_image === 'true') {
      image_url = null;
    } else if (req.file) {
      const uploadRes = await uploadOrReuseProductImage({
        filePath: req.file.path,
        filename: req.file.filename,
        mimeType: req.file.mimetype,
        code: product.code,
        name: name || product.name,
        queryOne,
        runSql
      });
      image_url = uploadRes.mediaUrl || uploadRes.image_url || ('/uploads/products/' + req.file.filename);
    }

    const nextName = name !== undefined && name !== '' ? name : null;
    const nextQty = quantity !== undefined && String(quantity).trim() !== '' ? parseInt(quantity, 10) : null;
    const nextUnit = unit !== undefined ? unit : null;
    const nextCategory = category !== undefined && category !== '' ? category : null;
    const nextMinStock = min_stock !== undefined && String(min_stock).trim() !== '' ? parseInt(min_stock, 10) : null;
    const nextIsActive = is_active !== undefined && String(is_active).trim() !== '' ? is_active : null;

    await runSql(
      `UPDATE products SET 
        barcode = ?,
        name = COALESCE(?, name),
        quantity = COALESCE(?, quantity),
        unit = COALESCE(?, unit),
        category = COALESCE(?, category),
        min_stock = COALESCE(?, min_stock),
        is_active = COALESCE(?, is_active),
        image_url = ?,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND project_id = ?`,
      [nextBarcode, nextName, Number.isNaN(nextQty) ? null : nextQty, nextUnit, nextCategory, Number.isNaN(nextMinStock) ? null : nextMinStock, nextIsActive, image_url, productId, req.projectId]
    );

    if (oldImageUrl && oldImageUrl !== image_url) {
      await deleteImageIfUnused(oldImageUrl, { queryOne, runSql, uploadsDir: getUploadsProductsDir() });
    }

    const updated = await queryOne('SELECT * FROM products WHERE id = ?', [productId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'UPDATE_PRODUCT',
      actionType: 'สินค้า',
      description: `แก้ไขข้อมูลสินค้า: [${product.code}] ${updated.name}`,
      details: { before: product, after: updated },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'product_changed', projectId: req.projectId, meta: { action: 'update', id: productId } });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/products/:id — Delete product (Admin Only, project-scoped + safe image cleanup)
app.delete('/api/products/:id', requireAdmin, resolveProjectContext(), async (req, res) => {
  try {
    const productId = parseInt(req.params.id, 10);
    const product = await queryOne('SELECT * FROM products WHERE id = ? AND project_id = ?', [productId, req.projectId]);
    if (!product) {
      return res.status(404).json({ error: 'ไม่พบสินค้าที่ต้องการลบ' });
    }

    await runSql('DELETE FROM products WHERE id = ? AND project_id = ?', [productId, req.projectId]);

    if (product.image_url) {
      await deleteImageIfUnused(product.image_url, { queryOne, runSql, uploadsDir: getUploadsProductsDir() });
    }

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'DELETE_PRODUCT',
      actionType: 'สินค้า',
      description: `ลบสินค้า: [${product.code}] ${product.name} (คงเหลือ: ${product.quantity} ${product.unit || ''})`,
      details: product,
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'product_changed', projectId: req.projectId, meta: { action: 'delete', id: productId } });
    res.json({ message: `ลบสินค้า [${product.code}] ${product.name} สำเร็จ`, deleted: product });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Technician Withdrawal History Helper (Self-Service & Warehouse)
// ============================================
function getBangkokDateOffset(daysOffset = 0) {
  const bkkMs = Date.now() + 7 * 3600 * 1000 + daysOffset * 86400 * 1000;
  return new Date(bkkMs).toISOString().slice(0, 10);
}

async function buildTechnicianWithdrawalsResponse({
  techId,
  projectId = null,
  period = '30d',
  startDate = null,
  endDate = null,
  status = 'all',
  search = '',
  clampTo30Days = false
}) {
  const todayBkk = getBangkokDateOffset(0);
  const minAllowed30d = getBangkokDateOffset(-30);

  let effectiveStart;
  let effectiveEnd = endDate && /^\d{4}-\d{2}-\d{2}$/.test(String(endDate)) ? String(endDate) : todayBkk;

  if (startDate && /^\d{4}-\d{2}-\d{2}$/.test(String(startDate))) {
    effectiveStart = String(startDate);
  } else if (period === '7d') {
    effectiveStart = getBangkokDateOffset(-7);
  } else if (period === 'month') {
    effectiveStart = `${todayBkk.slice(0, 7)}-01`;
  } else {
    effectiveStart = minAllowed30d;
  }

  if (clampTo30Days) {
    if (effectiveStart < minAllowed30d) effectiveStart = minAllowed30d;
    if (effectiveEnd > todayBkk) effectiveEnd = todayBkk;
  }

  const tech = await queryOne(
    `SELECT t.id, t.emp_code, t.name, t.department, t.project_id,
            p.code as project_code, p.name as project_name
     FROM technicians t
     LEFT JOIN projects p ON t.project_id = p.id
     WHERE t.id = ?`,
    [techId]
  );

  if (!tech) return null;

  const params = [techId];
  let sql = `
    SELECT
      w.id,
      w.product_id,
      COALESCE(p.code, '(ถูกลบ)') as code,
      COALESCE(p.name, '[สินค้าถูกลบ]') as product_name,
      COALESCE(p.unit, '-') as unit,
      p.image_url,
      w.quantity,
      w.returned_quantity,
      COALESCE(u.name, u.username, '-') as operator_name,
      w.note,
      w.created_at
    FROM withdrawals w
    LEFT JOIN products p ON w.product_id = p.id
    LEFT JOIN users u ON w.user_id = u.id
    WHERE w.technician_id = ?
  `;

  if (projectId !== null && projectId !== undefined) {
    sql += ' AND w.project_id = ?';
    params.push(projectId);
  }

  sql += ` AND ${dateExpr('w.created_at')} >= ? AND ${dateExpr('w.created_at')} <= ?`;
  params.push(effectiveStart, effectiveEnd);
  sql += ' ORDER BY w.created_at DESC';

  const rows = await queryAll(sql, params);

  // Resolve shared images for items with missing image_url (batch, no N+1)
  if (rows.length > 0) {
    const forImageResolve = rows.map((r) => ({ code: r.code, name: r.product_name, image_url: r.image_url }));
    await resolveSharedImagesForProducts(forImageResolve, { queryAll });
    for (let i = 0; i < rows.length; i++) {
      rows[i].image_url = forImageResolve[i].image_url || null;
    }
  }

  // Batch-fetch sub-return history (no N+1)
  const returnsByWithdrawalId = new Map();
  if (rows.length > 0) {
    const ids = rows.map((r) => Number(r.id));
    const placeholders = ids.map(() => '?').join(', ');
    const returnRows = await queryAll(
      `SELECT s.id, s.withdrawal_id, s.quantity, s.note, s.created_at,
              COALESCE(u.name, u.username, '-') as receiver_name
       FROM stock_in s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.withdrawal_id IN (${placeholders})
       ORDER BY s.created_at ASC`,
      ids
    );
    for (const rr of returnRows) {
      const wid = Number(rr.withdrawal_id);
      if (!returnsByWithdrawalId.has(wid)) returnsByWithdrawalId.set(wid, []);
      returnsByWithdrawalId.get(wid).push({
        id: rr.id,
        quantity: Number(rr.quantity) || 0,
        receiver_name: rr.receiver_name || '-',
        note: rr.note || '',
        created_at: rr.created_at
      });
    }
  }

  // Enrich items and compute summary across date range
  let totalQty = 0;
  let returnedQty = 0;
  let pendingCount = 0;
  let partialCount = 0;
  let returnedCount = 0;
  let pendingQty = 0;

  const enriched = rows.map((r) => {
    const qty = Number(r.quantity) || 0;
    const retQty = Number(r.returned_quantity) || 0;
    const remQty = Math.max(0, qty - retQty);
    const itemStatus = remQty === 0 ? 'returned' : (retQty > 0 ? 'partial' : 'pending');

    totalQty += qty;
    returnedQty += retQty;
    pendingQty += remQty;
    if (itemStatus === 'pending') pendingCount++;
    else if (itemStatus === 'partial') partialCount++;
    else returnedCount++;

    return {
      id: r.id,
      product_id: r.product_id,
      code: r.code,
      product_name: r.product_name,
      unit: r.unit,
      image_url: r.image_url || null,
      quantity: qty,
      returned_quantity: retQty,
      remaining_quantity: remQty,
      status: itemStatus,
      operator_name: r.operator_name || '-',
      note: r.note || '',
      created_at: r.created_at,
      returns: returnsByWithdrawalId.get(Number(r.id)) || []
    };
  });

  // Apply status & search filters
  let filtered = enriched;
  const cleanStatus = String(status || 'all').trim().toLowerCase();
  if (cleanStatus && cleanStatus !== 'all') {
    if (cleanStatus === 'unreturned') {
      filtered = filtered.filter((it) => it.status === 'pending' || it.status === 'partial');
    } else {
      filtered = filtered.filter((it) => it.status === cleanStatus);
    }
  }

  const cleanSearch = String(search || '').trim().toLowerCase();
  if (cleanSearch) {
    filtered = filtered.filter((it) =>
      String(it.code || '').toLowerCase().includes(cleanSearch) ||
      String(it.product_name || '').toLowerCase().includes(cleanSearch) ||
      String(it.note || '').toLowerCase().includes(cleanSearch) ||
      String(it.operator_name || '').toLowerCase().includes(cleanSearch)
    );
  }

  return {
    technician: {
      id: tech.id,
      emp_code: tech.emp_code,
      name: tech.name,
      department: tech.department || ''
    },
    project: {
      id: tech.project_id,
      code: tech.project_code || 'MAIN',
      name: tech.project_name || 'คลังกลาง'
    },
    dateRange: {
      startDate: effectiveStart,
      endDate: effectiveEnd,
      period: period || '30d'
    },
    summary: {
      totalWithdrawals: enriched.length,
      totalQty,
      returnedQty,
      pendingCount,
      partialCount,
      returnedCount,
      pendingQty
    },
    items: filtered
  };
}

// GET /api/me/withdrawals — Technician Self-Service Mobile Portal (max 30 days, strict DB identity)
app.get('/api/me/withdrawals', requireTechnicianRole, async (req, res) => {
  try {
    const me = await queryOne('SELECT technician_id FROM users WHERE id = ?', [req.user.id]);
    if (!me || !me.technician_id) {
      return res.status(403).json({
        error: 'บัญชีนี้ยังไม่ได้ผูกกับข้อมูลช่างซ่อมบำรุง กรุณาติดต่อผู้ดูแลระบบ',
        code: 'TECH_NOT_LINKED'
      });
    }

    const { period = '30d', startDate, endDate, status = 'all', search = '' } = req.query;
    const data = await buildTechnicianWithdrawalsResponse({
      techId: me.technician_id,
      projectId: null,
      period,
      startDate,
      endDate,
      status,
      search,
      clampTo30Days: true
    });

    if (!data) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลช่างที่ผูกกับบัญชีนี้' });
    }

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Technicians API
// ============================================

// GET /api/technicians — List technicians (project-scoped, or scope=all for Admin)
app.get('/api/technicians', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { active, scope } = req.query;

    if (scope === 'all' && req.user.role === 'admin') {
      let sql = `
        SELECT t.*,
               p.code as project_code,
               p.name as project_name,
               CASE WHEN u.id IS NOT NULL THEN 1 ELSE 0 END as has_account,
               u.username as account_username
        FROM technicians t
        LEFT JOIN projects p ON t.project_id = p.id
        LEFT JOIN users u ON u.technician_id = t.id
      `;
      const params = [];
      if (active !== undefined && active !== '') {
        sql += ' WHERE t.is_active = ?';
        params.push(parseInt(active, 10));
      }
      sql += ' ORDER BY p.is_default DESC, p.name ASC, t.name ASC';
      const rows = await queryAll(sql, params);
      return res.json(rows.map((r) => ({ ...r, has_account: Boolean(r.has_account) })));
    }

    let sql = `
      SELECT t.*,
             p.code as project_code,
             p.name as project_name,
             CASE WHEN u.id IS NOT NULL THEN 1 ELSE 0 END as has_account,
             u.username as account_username,
             COALESCE(pw.pending_items_count, 0) as pending_items_count,
             COALESCE(pw.pending_qty, 0) as pending_qty
      FROM technicians t
      LEFT JOIN projects p ON t.project_id = p.id
      LEFT JOIN users u ON u.technician_id = t.id
      LEFT JOIN (
        SELECT technician_id,
               COUNT(*) as pending_items_count,
               SUM(quantity - returned_quantity) as pending_qty
        FROM withdrawals
        WHERE project_id = ? AND quantity > returned_quantity
        GROUP BY technician_id
      ) pw ON pw.technician_id = t.id
      WHERE t.project_id = ?
    `;
    const params = [req.projectId, req.projectId];
    if (active !== undefined && active !== '') {
      sql += ' AND t.is_active = ?';
      params.push(parseInt(active, 10));
    }
    sql += ' ORDER BY t.name ASC';

    const rows = await queryAll(sql, params);
    res.json(
      rows.map((r) => ({
        ...r,
        has_account: Boolean(r.has_account),
        pending_items_count: Number(r.pending_items_count) || 0,
        pending_qty: Number(r.pending_qty) || 0
      }))
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/technicians/:id/withdrawals — Per-person withdrawal history (project-scoped)
app.get('/api/technicians/:id/withdrawals', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const techId = parseInt(req.params.id, 10);
    const tech = await queryOne('SELECT id, project_id FROM technicians WHERE id = ? AND project_id = ?', [techId, req.projectId]);
    if (!tech) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลช่างในโครงการนี้' });
    }

    const { period = '30d', startDate, endDate, status = 'all', search = '' } = req.query;
    const data = await buildTechnicianWithdrawalsResponse({
      techId,
      projectId: req.projectId,
      period,
      startDate,
      endDate,
      status,
      search,
      clampTo30Days: false
    });

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/technicians/:id/create-account — Create mobile portal account for technician (Admin Only)
app.post('/api/technicians/:id/create-account', requireAdmin, resolveProjectContext(), async (req, res) => {
  try {
    const techId = parseInt(req.params.id, 10);
    const tech = await queryOne('SELECT * FROM technicians WHERE id = ? AND project_id = ?', [techId, req.projectId]);
    if (!tech) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลช่างในโครงการนี้' });
    }

    const alreadyLinked = await queryOne('SELECT id, username FROM users WHERE technician_id = ?', [techId]);
    if (alreadyLinked) {
      return res.status(409).json({ error: `ช่างคนนี้มีบัญชีผู้ใช้งานอยู่แล้ว (${alreadyLinked.username})` });
    }

    const rawUsername = String((req.body && req.body.username) || tech.emp_code || '').trim();
    const rawPassword = String((req.body && req.body.password) || '').trim();

    if (!rawUsername || !rawPassword) {
      return res.status(400).json({ error: 'กรุณาระบุชื่อผู้ใช้ (Username) และรหัสผ่านเริ่มต้น' });
    }
    if (rawPassword.length < 6) {
      return res.status(400).json({ error: 'รหัสผ่านต้องมีความยาวอย่างน้อย 6 ตัวอักษร' });
    }

    const dupUser = await queryOne('SELECT id FROM users WHERE username = ?', [rawUsername]);
    if (dupUser) {
      return res.status(409).json({ error: `ชื่อผู้ใช้ "${rawUsername}" มีอยู่ในระบบแล้ว` });
    }

    const hash = bcrypt.hashSync(rawPassword, 10);
    const ins = await runSql(
      "INSERT INTO users (username, password_hash, name, role, technician_id, is_setup_complete) VALUES (?, ?, ?, 'technician', ?, ?)",
      [rawUsername, hash, tech.name, tech.id, 0]
    );

    const newUser = await queryOne(
      'SELECT id, username, name, role, technician_id, is_active, created_at FROM users WHERE id = ?',
      [ins.lastId]
    );

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'CREATE_TECH_ACCOUNT',
      actionType: 'ผู้ใช้งาน',
      description: `สร้างบัญชีมือถือให้ช่าง ${tech.name} (Username: ${rawUsername})`,
      details: { technician_id: tech.id, username: rawUsername },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'technician_changed', projectId: req.projectId, meta: { action: 'create_account', id: tech.id } });
    res.status(201).json({ message: `สร้างบัญชีมือถือ "${rawUsername}" ให้ช่าง ${tech.name} สำเร็จ`, user: newUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/technicians — Add technician (project-scoped, global emp_code uniqueness)
app.post('/api/technicians', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { name, department, emp_code } = req.body;
    const cleanEmpCode = emp_code ? String(emp_code).trim() : null;
    if (!name) {
      return res.status(400).json({ error: 'ต้องระบุชื่อช่าง' });
    }
    
    // Check global emp_code uniqueness across all projects
    if (cleanEmpCode) {
      const existing = await queryOne(
        `SELECT t.id, t.project_id, p.name as project_name
         FROM technicians t
         LEFT JOIN projects p ON t.project_id = p.id
         WHERE t.emp_code = ?`,
        [cleanEmpCode]
      );
      if (existing) {
        if (Number(existing.project_id) !== Number(req.projectId)) {
          return res.status(409).json({
            error: `รหัสพนักงาน ${cleanEmpCode} มีอยู่แล้วในโครงการ "${existing.project_name || 'อื่น'}"`
          });
        }
        return res.status(409).json({ error: 'รหัสพนักงาน ' + cleanEmpCode + ' มีอยู่แล้วในโครงการนี้' });
      }
    }

    const result = await runSql(
      'INSERT INTO technicians (project_id, name, department, emp_code) VALUES (?, ?, ?, ?)',
      [req.projectId, String(name).trim(), department ? String(department).trim() : '', cleanEmpCode]
    );
    const tech = await queryOne('SELECT * FROM technicians WHERE id = ?', [result.lastId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'CREATE_TECH',
      actionType: 'ช่างเทคนิค',
      description: `เพิ่มข้อมูลช่าง: ${tech.name} (รหัสพนักงาน: ${cleanEmpCode || '-'}, แผนก: ${tech.department || '-'})`,
      details: tech,
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'technician_changed', projectId: req.projectId, meta: { action: 'create', id: tech.id } });
    res.status(201).json(tech);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/technicians/:id — Update technician (with safe Admin project transfer)
app.put('/api/technicians/:id', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { name, department, is_active, emp_code, project_id } = req.body;
    const techId = parseInt(req.params.id, 10);

    const existingTech = req.user.role === 'admin'
      ? await queryOne('SELECT * FROM technicians WHERE id = ?', [techId])
      : await queryOne('SELECT * FROM technicians WHERE id = ? AND project_id = ?', [techId, req.projectId]);

    if (!existingTech) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลช่าง' });
    }

    // Handle optional project transfer (Admin only, requires 0 unreturned withdrawals in old project)
    let nextProjectId = Number(existingTech.project_id);
    if (project_id !== undefined && project_id !== null && String(project_id).trim() !== '') {
      const targetProjId = parseInt(project_id, 10);
      if (!Number.isNaN(targetProjId) && targetProjId !== nextProjectId) {
        if (req.user.role !== 'admin') {
          return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้นที่ย้ายโครงการช่างได้', code: 'ADMIN_ONLY' });
        }
        const targetProj = await queryOne('SELECT id, name FROM projects WHERE id = ? AND is_active = 1', [targetProjId]);
        if (!targetProj) {
          return res.status(404).json({ error: 'ไม่พบโครงการปลายทางที่เลือก' });
        }
        const unreturned = await queryOne(
          'SELECT COUNT(*) as cnt FROM withdrawals WHERE technician_id = ? AND project_id = ? AND quantity > returned_quantity',
          [techId, existingTech.project_id]
        );
        if (unreturned && Number(unreturned.cnt) > 0) {
          return res.status(400).json({
            error: `ไม่สามารถย้ายโครงการได้ เนื่องจากช่างยังมีรายการเบิกค้างคืนอยู่ ${unreturned.cnt} รายการในโครงการเดิม`
          });
        }
        nextProjectId = targetProjId;
      }
    }

    // Determine new emp_code (null if empty string or explicitly cleared)
    let newEmpCode = existingTech.emp_code;
    if (emp_code !== undefined) {
      newEmpCode = emp_code ? String(emp_code).trim() : null;
    }

    // Check global emp_code uniqueness
    if (newEmpCode) {
      const duplicate = await queryOne(
        `SELECT t.id, t.project_id, p.name as project_name
         FROM technicians t
         LEFT JOIN projects p ON t.project_id = p.id
         WHERE t.emp_code = ? AND t.id != ?`,
        [newEmpCode, techId]
      );
      if (duplicate) {
        return res.status(409).json({
          error: `รหัสพนักงาน ${newEmpCode} มีคนใช้แล้ว (โครงการ "${duplicate.project_name || '-'}")`
        });
      }
    }

    const newName = (name !== undefined && name !== null) ? String(name).trim() : existingTech.name;
    const newDept = (department !== undefined && department !== null) ? String(department).trim() : existingTech.department;
    const newActive = is_active !== undefined ? is_active : existingTech.is_active;

    await runSql(
      `UPDATE technicians SET 
        project_id = ?,
        name = ?, 
        department = ?,
        is_active = ?,
        emp_code = ?
       WHERE id = ?`,
      [nextProjectId, newName, newDept, newActive, newEmpCode, techId]
    );
    const tech = await queryOne('SELECT * FROM technicians WHERE id = ?', [techId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: nextProjectId,
      action: 'UPDATE_TECH',
      actionType: 'ช่างเทคนิค',
      description: `แก้ไขข้อมูลช่าง: ${tech.name} (รหัส: ${tech.emp_code || '-'}, สถานะ: ${tech.is_active ? 'ปกติ' : 'ปิดใช้งาน'})`,
      details: { before: existingTech, after: tech },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'technician_changed', projectId: existingTech.project_id, meta: { action: 'update', id: techId } });
    if (nextProjectId !== Number(existingTech.project_id)) {
      broadcastRealtimeEvent({ type: 'technician_changed', projectId: nextProjectId, meta: { action: 'transfer', id: techId } });
    }
    res.json(tech);
  } catch (err) {
    console.error('Error updating technician:', err);
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Users API (Admin Only — 3 Roles + Project Assignments + Technician Link)
// ============================================

app.get('/api/users', requireAdmin, async (req, res) => {
  try {
    const users = await queryAll(
      `SELECT u.id, u.username, u.name, u.role, u.technician_id, u.is_active,
              u.security_question, u.security_answer, u.created_at,
              t.name as technician_name, t.emp_code as technician_emp_code,
              tp.name as technician_project_name
       FROM users u
       LEFT JOIN technicians t ON u.technician_id = t.id
       LEFT JOIN projects tp ON t.project_id = tp.id
       ORDER BY u.name ASC`
    );

    const assignments = await queryAll(
      `SELECT up.user_id, p.id, p.code, p.name
       FROM user_projects up
       JOIN projects p ON up.project_id = p.id
       ORDER BY p.is_default DESC, p.id ASC`
    );

    const projectsByUser = new Map();
    for (const a of assignments) {
      const uid = Number(a.user_id);
      if (!projectsByUser.has(uid)) projectsByUser.set(uid, []);
      projectsByUser.get(uid).push({ id: Number(a.id), code: a.code, name: a.name });
    }

    res.json(
      users.map((u) => {
        const projs = projectsByUser.get(Number(u.id)) || [];
        return {
          ...u,
          project_ids: projs.map((p) => p.id),
          projects: projs
        };
      })
    );
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/users', requireAdmin, async (req, res) => {
  try {
    const { username, password, name, role = 'staff', project_ids = [], technician_id = null } = req.body;
    const cleanRole = ['admin', 'staff', 'technician', 'housekeeper'].includes(role) ? role : 'staff';
    
    if (!username || !password) {
      return res.status(400).json({ error: 'กรุณากรอกข้อมูลที่จำเป็นให้ครบถ้วน (Username, Password)' });
    }

    const existing = await queryOne('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      return res.status(409).json({ error: 'ชื่อผู้ใช้นี้มีอยู่ในระบบแล้ว' });
    }

    let linkedTechId = null;
    let displayName = name && String(name).trim() ? String(name).trim() : '(รอยืนยันตัวตน)';

    if (cleanRole === 'technician') {
      linkedTechId = technician_id ? parseInt(technician_id, 10) : null;
      if (!linkedTechId || Number.isNaN(linkedTechId)) {
        return res.status(400).json({ error: 'บัญชีช่างซ่อมบำรุงต้องระบุช่างที่ต้องการผูกบัญชี' });
      }
      const tech = await queryOne('SELECT id, name FROM technicians WHERE id = ?', [linkedTechId]);
      if (!tech) {
        return res.status(404).json({ error: 'ไม่พบข้อมูลช่างที่เลือก' });
      }
      const dupTech = await queryOne('SELECT id, username FROM users WHERE technician_id = ?', [linkedTechId]);
      if (dupTech) {
        return res.status(409).json({ error: `ช่างคนนี้ผูกกับบัญชี "${dupTech.username}" อยู่แล้ว` });
      }
      if (!name || !String(name).trim()) {
        displayName = tech.name;
      }
    }

    const cleanProjectIds = ['staff', 'housekeeper'].includes(cleanRole) && Array.isArray(project_ids)
      ? Array.from(new Set(project_ids.map((id) => parseInt(id, 10)).filter((n) => !Number.isNaN(n))))
      : [];

    const hash = bcrypt.hashSync(password, 10);

    const newUserId = await runTransaction(async ({ runSql: txRunSql }) => {
      const result = await txRunSql(
        'INSERT INTO users (username, password_hash, name, role, technician_id, is_setup_complete) VALUES (?, ?, ?, ?, ?, ?)',
        [username, hash, displayName, cleanRole, linkedTechId, 0]
      );
      const uid = result.lastId;
      for (const pid of cleanProjectIds) {
        await txRunSql('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [uid, pid]);
      }
      return uid;
    });
    
    const newUser = await queryOne(
      'SELECT id, username, name, role, technician_id, is_active, created_at FROM users WHERE id = ?',
      [newUserId]
    );

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: null,
      action: 'CREATE_USER',
      actionType: 'ผู้ใช้งาน',
      description: `สร้างผู้ใช้งานใหม่: ${username} (สิทธิ์: ${cleanRole})`,
      details: { username, role: cleanRole, project_ids: cleanProjectIds, technician_id: linkedTechId },
      ip: getClientIp(req)
    });

    res.status(201).json({ ...newUser, project_ids: cleanProjectIds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/users/:id', requireAdmin, async (req, res) => {
  try {
    const { password, name, role, is_active, security_question, security_answer, project_ids, technician_id } = req.body;
    const userId = parseInt(req.params.id, 10);

    const user = await queryOne('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้งาน' });
    }

    const nextRole = role && ['admin', 'staff', 'technician', 'housekeeper'].includes(role) ? role : user.role;
    let nextTechId = user.technician_id || null;

    if (nextRole === 'technician') {
      if (technician_id !== undefined) {
        nextTechId = technician_id ? parseInt(technician_id, 10) : null;
      }
      if (!nextTechId || Number.isNaN(nextTechId)) {
        return res.status(400).json({ error: 'บัญชีช่างซ่อมบำรุงต้องระบุช่างที่ต้องการผูกบัญชี' });
      }
      const tech = await queryOne('SELECT id FROM technicians WHERE id = ?', [nextTechId]);
      if (!tech) {
        return res.status(404).json({ error: 'ไม่พบข้อมูลช่างที่เลือก' });
      }
      const dupTech = await queryOne('SELECT id, username FROM users WHERE technician_id = ? AND id != ?', [nextTechId, userId]);
      if (dupTech) {
        return res.status(409).json({ error: `ช่างคนนี้ผูกกับบัญชี "${dupTech.username}" อยู่แล้ว` });
      }
    } else {
      nextTechId = null;
    }

    const shouldUpdateProjects = Array.isArray(project_ids) || !['staff', 'housekeeper'].includes(nextRole);
    const cleanProjectIds = ['staff', 'housekeeper'].includes(nextRole) && Array.isArray(project_ids)
      ? Array.from(new Set(project_ids.map((id) => parseInt(id, 10)).filter((n) => !Number.isNaN(n))))
      : [];

    await runTransaction(async ({ runSql: txRunSql }) => {
      if (password) {
        const hash = bcrypt.hashSync(password, 10);
        await txRunSql('UPDATE users SET password_hash = ? WHERE id = ?', [hash, userId]);
      }

      await txRunSql(
        `UPDATE users SET 
          name = COALESCE(?, name),
          role = ?,
          technician_id = ?,
          is_active = COALESCE(?, is_active),
          security_question = COALESCE(?, security_question),
          security_answer = COALESCE(?, security_answer)
         WHERE id = ?`,
        [name ?? null, nextRole, nextTechId, is_active ?? null, security_question ?? null, security_answer ?? null, userId]
      );

      if (shouldUpdateProjects) {
        await txRunSql('DELETE FROM user_projects WHERE user_id = ?', [userId]);
        if (['staff', 'housekeeper'].includes(nextRole)) {
          for (const pid of cleanProjectIds) {
            await txRunSql('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [userId, pid]);
          }
        }
      }
    });

    const updated = await queryOne(
      'SELECT id, username, name, role, technician_id, is_active, security_question, security_answer, created_at FROM users WHERE id = ?',
      [userId]
    );
    const assigned = await queryAll('SELECT project_id FROM user_projects WHERE user_id = ?', [userId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: null,
      action: 'UPDATE_USER',
      actionType: 'ผู้ใช้งาน',
      description: `แก้ไขข้อมูลผู้ใช้: ${user.username} (ชื่อ: ${updated.name || '-'}, สิทธิ์: ${updated.role}, สถานะ: ${updated.is_active ? 'ปกติ' : 'ระงับ'})` + (password ? ' [เปลี่ยนรหัสผ่าน]' : ''),
      details: {
        username: user.username,
        role: updated.role,
        is_active: updated.is_active,
        technician_id: updated.technician_id,
        project_ids: assigned.map((r) => Number(r.project_id)),
        passwordChanged: !!password
      },
      ip: getClientIp(req)
    });

    res.json({ ...updated, project_ids: assigned.map((r) => Number(r.project_id)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/users/:id', requireAdmin, async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (Number.isNaN(userId)) {
      return res.status(400).json({ error: 'รหัสผู้ใช้งานไม่ถูกต้อง' });
    }

    if (Number(userId) === Number(req.user.id)) {
      return res.status(400).json({ error: 'ไม่สามารถลบบัญชีที่กำลังใช้งานอยู่ได้' });
    }

    const target = await queryOne(
      'SELECT id, username, name, role, technician_id, is_active FROM users WHERE id = ?',
      [userId]
    );
    if (!target) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้งานที่ต้องการลบ' });
    }

    if (target.role === 'admin') {
      const otherAdmins = await queryOne(
        "SELECT COUNT(*) as cnt FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?",
        [userId]
      );
      if (!otherAdmins || Number(otherAdmins.cnt) === 0) {
        return res.status(400).json({ error: 'ไม่สามารถลบผู้ดูแลระบบคนสุดท้ายได้' });
      }
    }

    await runTransaction(async ({ runSql: txRunSql }) => {
      // Preserve historical records by detaching nullable user_id references
      await txRunSql('UPDATE withdrawals SET user_id = NULL WHERE user_id = ?', [userId]);
      await txRunSql('UPDATE stock_in SET user_id = NULL WHERE user_id = ?', [userId]);
      await txRunSql('UPDATE activity_logs SET user_id = NULL WHERE user_id = ?', [userId]);
      await txRunSql('DELETE FROM user_projects WHERE user_id = ?', [userId]);
      await txRunSql('DELETE FROM users WHERE id = ?', [userId]);
    });

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: null,
      action: 'DELETE_USER',
      actionType: 'ผู้ใช้งาน',
      description: `ลบผู้ใช้งาน: ${target.username} (${target.name || '-'}, สิทธิ์: ${target.role})`,
      details: { deleted_user_id: target.id, username: target.username, name: target.name, role: target.role, technician_id: target.technician_id },
      ip: getClientIp(req)
    });

    res.json({
      message: `ลบผู้ใช้งาน "${target.username}" สำเร็จ`,
      deleted: target
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Withdrawals API (Project-Scoped)
// ============================================

// GET /api/scan/:code — Smart scan endpoint (checks technician globally for cross-project guard, then project product)
app.get('/api/scan/:code', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const code = String(req.params.code || '').trim();
    
    // Check technician first (globally so we can return a clear cross-project warning)
    const tech = await queryOne(
      `SELECT t.*, p.name as project_name, p.code as project_code
       FROM technicians t
       LEFT JOIN projects p ON t.project_id = p.id
       WHERE t.emp_code = ? AND t.is_active = 1`,
      [code]
    );
    if (tech) {
      if (Number(tech.project_id) !== Number(req.projectId)) {
        return res.status(403).json({
          error: `ช่าง "${tech.name}" สังกัดโครงการ "${tech.project_name || tech.project_code}" ไม่สามารถเบิกข้ามโครงการได้`,
          code: 'TECH_WRONG_PROJECT'
        });
      }
      return res.json({ type: 'technician', data: tech });
    }
    
    // Check product by code OR real product barcode within active project
    const product = await queryOne(
      'SELECT * FROM products WHERE project_id = ? AND (code = ? OR barcode = ? OR LOWER(code) = LOWER(?) OR LOWER(barcode) = LOWER(?)) AND is_active = 1',
      [req.projectId, code, code, code, code]
    );
    if (product) {
      await resolveSharedImagesForProducts([product], { queryAll });
      return res.json({ type: 'product', data: product });
    }
    
    return res.status(404).json({ error: 'ไม่พบข้อมูลช่าง หรือสินค้าที่ระบุในโครงการนี้' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/withdraw/batch — Withdraw multiple products (POS style, atomic transaction, project-scoped)
app.post('/api/withdraw/batch', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { technician_id, items, note } = req.body;

    if (!technician_id || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'ข้อมูลตะกร้าสินค้าไม่ครบถ้วน' });
    }

    for (const item of items) {
      const qty = parseInt(item.quantity, 10);
      if (!item.product_id || Number.isNaN(qty) || qty <= 0) {
        return res.status(400).json({ error: 'จำนวนเบิกสินค้าต้องมากกว่า 0' });
      }
    }

    const { tech, records } = await runTransaction(async ({ queryOne: txQueryOne, runSql: txRunSql }) => {
      // Verify technician belongs to this project & is active
      const foundTech = await txQueryOne(
        'SELECT * FROM technicians WHERE id = ? AND project_id = ? AND is_active = 1',
        [technician_id, req.projectId]
      );
      if (!foundTech) {
        const err = new Error('ไม่พบข้อมูลช่างในโครงการนี้ หรือช่างถูกระงับการใช้งาน');
        err.statusCode = 404;
        throw err;
      }

      const txRecords = [];
      for (const item of items) {
        const qty = parseInt(item.quantity, 10);
        const product = await txQueryOne(
          'SELECT id, name, quantity, unit FROM products WHERE id = ? AND project_id = ?',
          [item.product_id, req.projectId]
        );
        if (!product) {
          const err = new Error(`ไม่พบสินค้า ID: ${item.product_id} ในโครงการนี้`);
          err.statusCode = 404;
          throw err;
        }

        // Atomic conditional stock deduction (prevents negative stock under concurrent multi-PC withdrawals)
        const updateRes = await txRunSql(
          'UPDATE products SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ? AND quantity >= ?',
          [qty, item.product_id, req.projectId, qty]
        );

        if (!updateRes || updateRes.changes === 0) {
          const latest = await txQueryOne('SELECT quantity, name FROM products WHERE id = ?', [item.product_id]);
          const avail = latest ? latest.quantity : 0;
          const err = new Error(`สต็อกไม่เพียงพอสำหรับ: ${product.name} (เหลือ ${avail})`);
          err.statusCode = 400;
          throw err;
        }

        const result = await txRunSql(
          'INSERT INTO withdrawals (project_id, product_id, technician_id, user_id, quantity, note) VALUES (?, ?, ?, ?, ?, ?)',
          [req.projectId, item.product_id, technician_id, req.user.id, qty, note || '']
        );

        txRecords.push({ product_id: item.product_id, withdrawal_id: result.lastId });
      }

      return { tech: foundTech, records: txRecords };
    });

    broadcastRealtimeEvent({
      type: 'withdrawal_created',
      projectId: req.projectId,
      technicianId: technician_id,
      meta: { count: records.length }
    });

    res.status(201).json({
      message: `เบิกสินค้า ${items.length} รายการสำเร็จ`,
      technician: tech,
      records
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// POST /api/withdraw — Withdraw product (legacy single operation, atomic transaction, project-scoped)
app.post('/api/withdraw', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { product_id, technician_id, quantity, note } = req.body;
    const qty = parseInt(quantity, 10);

    if (!product_id || !technician_id || Number.isNaN(qty) || qty <= 0) {
      return res.status(400).json({ error: 'ข้อมูลไม่ครบถ้วน' });
    }

    const txResult = await runTransaction(async ({ queryOne: txQueryOne, runSql: txRunSql }) => {
      const product = await txQueryOne('SELECT * FROM products WHERE id = ? AND project_id = ?', [product_id, req.projectId]);
      if (!product) {
        const err = new Error('ไม่พบสินค้าในโครงการนี้');
        err.statusCode = 404;
        throw err;
      }

      const tech = await txQueryOne('SELECT * FROM technicians WHERE id = ? AND project_id = ?', [technician_id, req.projectId]);
      if (!tech) {
        const err = new Error('ไม่พบข้อมูลช่างในโครงการนี้');
        err.statusCode = 404;
        throw err;
      }

      const updateRes = await txRunSql(
        'UPDATE products SET quantity = quantity - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ? AND quantity >= ?',
        [qty, product_id, req.projectId, qty]
      );
      if (!updateRes || updateRes.changes === 0) {
        const latest = await txQueryOne('SELECT quantity, unit FROM products WHERE id = ?', [product_id]);
        const avail = latest ? latest.quantity : 0;
        const err = new Error(`สต็อกไม่เพียงพอ (คงเหลือ ${avail} ${product.unit || ''})`);
        err.statusCode = 400;
        throw err;
      }

      const result = await txRunSql(
        'INSERT INTO withdrawals (project_id, product_id, technician_id, user_id, quantity, note) VALUES (?, ?, ?, ?, ?, ?)',
        [req.projectId, product_id, technician_id, req.user.id, qty, note || '']
      );

      const updatedProduct = await txQueryOne('SELECT * FROM products WHERE id = ?', [product_id]);
      return { result, product, updatedProduct, tech };
    });

    broadcastRealtimeEvent({
      type: 'withdrawal_created',
      projectId: req.projectId,
      technicianId: technician_id,
      meta: { withdrawal_id: txResult.result.lastId }
    });

    res.status(201).json({
      withdrawal_id: txResult.result.lastId,
      product: txResult.updatedProduct,
      technician: txResult.tech,
      quantity_withdrawn: qty,
      remaining: txResult.updatedProduct.quantity,
      message: `เบิก ${txResult.product.name} จำนวน ${qty} ${txResult.product.unit} สำเร็จ`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// GET /api/withdrawals — List withdrawals with filters (project-scoped)
app.get('/api/withdrawals', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { date, technician_id, product_id, page = 1, limit = 50 } = req.query;
    
    let sql = `
      SELECT w.*, COALESCE(p.code, '(ถูกลบ)') as code, COALESCE(p.name, '[สินค้าถูกลบ]') as product_name, COALESCE(p.unit, '-') as unit, t.name as technician_name
      FROM withdrawals w
      LEFT JOIN products p ON w.product_id = p.id
      JOIN technicians t ON w.technician_id = t.id
      WHERE w.project_id = ?
    `;
    const params = [req.projectId];

    if (date) {
      sql += ` AND ${dateExpr('w.created_at')} = ?`;
      params.push(date);
    }

    if (technician_id) {
      sql += ` AND w.technician_id = ?`;
      params.push(parseInt(technician_id, 10));
    }

    if (product_id) {
      sql += ` AND w.product_id = ?`;
      params.push(parseInt(product_id, 10));
    }

    // Count
    const countSql = sql.replace(/SELECT w\.\*.*FROM/, 'SELECT COUNT(*) as total FROM');
    const total = await queryOne(countSql, params);

    sql += ` ORDER BY w.created_at DESC`;
    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    sql += ` LIMIT ? OFFSET ?`;
    params.push(parseInt(limit, 10), offset);

    const withdrawals = await queryAll(sql, params);

    res.json({
      data: withdrawals,
      total: total ? Number(total.total) : 0,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Stock In API (Project-Scoped)
// ============================================

// POST /api/stock-in — Receive stock (project-scoped)
app.post('/api/stock-in', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { product_id, quantity, note } = req.body;
    const qty = parseInt(quantity, 10);
    if (!product_id || Number.isNaN(qty) || qty <= 0) {
      return res.status(400).json({ error: 'ข้อมูลไม่ครบถ้วน' });
    }

    const { product, updated } = await runTransaction(async ({ queryOne: txQueryOne, runSql: txRunSql }) => {
      const found = await txQueryOne('SELECT * FROM products WHERE id = ? AND project_id = ?', [product_id, req.projectId]);
      if (!found) {
        const err = new Error('ไม่พบสินค้าในโครงการนี้');
        err.statusCode = 404;
        throw err;
      }

      await txRunSql(
        'INSERT INTO stock_in (project_id, product_id, user_id, quantity, note) VALUES (?, ?, ?, ?, ?)',
        [req.projectId, product_id, req.user.id, qty, note || '']
      );

      await txRunSql(
        'UPDATE products SET quantity = quantity + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
        [qty, product_id, req.projectId]
      );

      const nextProd = await txQueryOne('SELECT * FROM products WHERE id = ?', [product_id]);
      return { product: found, updated: nextProd };
    });

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'STOCK_IN',
      actionType: 'สต็อก',
      description: `รับเข้าสินค้า: [${product.code}] ${product.name} จำนวน +${qty} ${product.unit || ''} (คงเหลือใหม่: ${updated.quantity})`,
      details: { code: product.code, name: product.name, quantity: qty, note: note || '', newQuantity: updated.quantity },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({ type: 'stock_changed', projectId: req.projectId, meta: { action: 'stock_in', product_id } });

    res.status(201).json({
      product: updated,
      message: `รับเข้า ${product.name} จำนวน ${qty} ${product.unit} สำเร็จ`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// GET /api/withdrawals/pending/:emp_code — Get pending withdrawals for a technician (project-scoped)
app.get('/api/withdrawals/pending/:emp_code', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const code = String(req.params.emp_code || '').trim();
    const tech = await queryOne(
      `SELECT t.*, p.name as project_name, p.code as project_code
       FROM technicians t
       LEFT JOIN projects p ON t.project_id = p.id
       WHERE t.emp_code = ? AND t.is_active = 1`,
      [code]
    );
    
    if (!tech) {
      return res.status(404).json({ error: 'ไม่พบข้อมูลช่าง หรือช่างถูกระงับการใช้งาน' });
    }

    if (Number(tech.project_id) !== Number(req.projectId)) {
      return res.status(403).json({
        error: `ช่าง "${tech.name}" สังกัดโครงการ "${tech.project_name || tech.project_code}" กรุณาสลับโครงการก่อนทำรายการคืน`,
        code: 'TECH_WRONG_PROJECT'
      });
    }

    const pending = await queryAll(
      `SELECT w.*, p.code, p.name as product_name, p.unit
       FROM withdrawals w
       JOIN products p ON w.product_id = p.id
       WHERE w.technician_id = ? AND w.project_id = ? AND w.quantity > w.returned_quantity
       ORDER BY w.created_at DESC`,
      [tech.id, req.projectId]
    );

    res.json({ technician: tech, items: pending });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/stock-in/return — Process return from technician (batch, atomic transaction, project-scoped)
app.post('/api/stock-in/return', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { technician_id, returns } = req.body;
    
    if (!technician_id || !returns || !Array.isArray(returns) || returns.length === 0) {
      return res.status(400).json({ error: 'ข้อมูลการคืนไม่ครบถ้วน' });
    }

    for (const item of returns) {
      const qty = parseInt(item.quantity, 10);
      if (!item.withdrawal_id || Number.isNaN(qty) || qty <= 0) {
        return res.status(400).json({ error: 'จำนวนคืนต้องมากกว่า 0' });
      }
    }

    const receiverName = req.user.name || req.user.username;

    const { tech, totalReturned, totalReturnedQty, returnedItems } = await runTransaction(async ({ queryOne: txQueryOne, runSql: txRunSql }) => {
      const foundTech = await txQueryOne('SELECT * FROM technicians WHERE id = ? AND project_id = ?', [technician_id, req.projectId]);
      if (!foundTech) {
        const err = new Error('ไม่พบข้อมูลช่างในโครงการนี้');
        err.statusCode = 404;
        throw err;
      }

      let count = 0;
      let totalQty = 0;
      const itemsDone = [];

      for (const item of returns) {
        const qty = parseInt(item.quantity, 10);
        const w = await txQueryOne(
          'SELECT w.*, p.name, p.code, p.unit FROM withdrawals w JOIN products p ON w.product_id = p.id WHERE w.id = ? AND w.technician_id = ? AND w.project_id = ?',
          [item.withdrawal_id, technician_id, req.projectId]
        );
        if (!w) {
          const err = new Error(`ไม่พบข้อมูลการเบิก ID: ${item.withdrawal_id} ในโครงการนี้`);
          err.statusCode = 404;
          throw err;
        }

        // Atomic conditional update to prevent returning more than withdrawn
        const updRes = await txRunSql(
          'UPDATE withdrawals SET returned_quantity = returned_quantity + ? WHERE id = ? AND project_id = ? AND (quantity - returned_quantity) >= ?',
          [qty, item.withdrawal_id, req.projectId, qty]
        );
        if (!updRes || updRes.changes === 0) {
          const remaining = w.quantity - w.returned_quantity;
          const err = new Error(`คืนเกินจำนวนที่เบิกไป (คืนได้สูงสุด ${remaining})`);
          err.statusCode = 400;
          throw err;
        }

        // Increase stock
        await txRunSql(
          'UPDATE products SET quantity = quantity + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
          [qty, w.product_id, req.projectId]
        );

        // Log in stock_in (stores user_id of the staff/admin who received the return)
        await txRunSql(
          'INSERT INTO stock_in (project_id, product_id, user_id, withdrawal_id, quantity, note) VALUES (?, ?, ?, ?, ?, ?)',
          [req.projectId, w.product_id, req.user.id, item.withdrawal_id, qty, item.note || `คืนจากช่าง: ${foundTech.name} (ผู้รับคืน: ${receiverName})`]
        );

        itemsDone.push({
          withdrawal_id: item.withdrawal_id,
          product_id: w.product_id,
          code: w.code,
          name: w.name,
          quantity: qty,
          unit: w.unit || '',
          note: item.note || null
        });
        totalQty += qty;
        count++;
      }

      return { tech: foundTech, totalReturned: count, totalReturnedQty: totalQty, returnedItems: itemsDone };
    });

    const itemSummaryText = returnedItems
      .slice(0, 3)
      .map(it => `[${it.code}] ${it.name} x${it.quantity}${it.unit ? ' ' + it.unit : ''}`)
      .join(', ') + (returnedItems.length > 3 ? ` และอีก ${returnedItems.length - 3} รายการ` : '');

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'RETURN_STOCK',
      actionType: 'คืนสต๊อก',
      description: `รับคืนสินค้าจากช่าง: ${tech.name} จำนวน ${totalReturned} รายการ (รวม ${totalReturnedQty}) — ผู้รับคืน: ${receiverName} (${req.user.username}) | ${itemSummaryText}`,
      details: {
        receiver_id: req.user.id,
        receiver_username: req.user.username,
        receiver_name: receiverName,
        technician_id: tech.id,
        technician: tech.name,
        technician_emp_code: tech.emp_code || null,
        itemsReturned: totalReturned,
        totalQty: totalReturnedQty,
        items: returnedItems
      },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({
      type: 'return_created',
      projectId: req.projectId,
      technicianId: technician_id,
      meta: { totalReturned, totalReturnedQty }
    });

    res.status(201).json({
      message: `บันทึกรับคืนสินค้า ${totalReturned} รายการสำเร็จ (ผู้รับคืน: ${receiverName})`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// ============================================
// Reports API (Project-Scoped)
// ============================================

// GET /api/reports/dashboard — Dashboard summary (project-scoped)
app.get('/api/reports/dashboard', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const totalProducts = await queryOne(
      'SELECT COUNT(*) as count FROM products WHERE project_id = ? AND is_active = 1',
      [req.projectId]
    );
    const lowStock = await queryOne(
      'SELECT COUNT(*) as count FROM products WHERE project_id = ? AND is_active = 1 AND quantity > 0 AND quantity <= min_stock AND min_stock > 0',
      [req.projectId]
    );
    const outOfStock = await queryOne(
      'SELECT COUNT(*) as count FROM products WHERE project_id = ? AND is_active = 1 AND quantity = 0',
      [req.projectId]
    );
    const todayWithdrawals = await queryOne(
      `SELECT COUNT(*) as count, COALESCE(SUM(quantity), 0) as total_qty 
       FROM withdrawals WHERE project_id = ? AND ${dateExpr('created_at')} = ${todayDateExpr()}`,
      [req.projectId]
    );
    const todayStockIn = await queryOne(
      `SELECT COUNT(*) as count, COALESCE(SUM(quantity), 0) as total_qty 
       FROM stock_in WHERE project_id = ? AND ${dateExpr('created_at')} = ${todayDateExpr()}`,
      [req.projectId]
    );
    const recentWithdrawals = await queryAll(
      `SELECT w.*, COALESCE(p.code, '(ถูกลบ)') as code, COALESCE(p.name, '[สินค้าถูกลบ]') as product_name, COALESCE(p.unit, '-') as unit, t.name as technician_name
       FROM withdrawals w
       LEFT JOIN products p ON w.product_id = p.id
       JOIN technicians t ON w.technician_id = t.id
       WHERE w.project_id = ?
       ORDER BY w.created_at DESC LIMIT 10`,
      [req.projectId]
    );

    res.json({
      project: { id: req.project.id, code: req.project.code, name: req.project.name },
      totalProducts: totalProducts ? Number(totalProducts.count) : 0,
      lowStock: lowStock ? Number(lowStock.count) : 0,
      outOfStock: outOfStock ? Number(outOfStock.count) : 0,
      todayWithdrawals: todayWithdrawals || { count: 0, total_qty: 0 },
      todayStockIn: todayStockIn || { count: 0, total_qty: 0 },
      recentWithdrawals
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/low-stock — Low stock items (project-scoped)
app.get('/api/reports/low-stock', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const items = await queryAll(
      `SELECT * FROM products 
       WHERE project_id = ? AND is_active = 1 AND quantity > 0 AND quantity <= min_stock AND min_stock > 0
       ORDER BY quantity ASC`,
      [req.projectId]
    );
    res.json(items);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/daily — Daily withdrawal summary (Asia/Bangkok UTC+7, project-scoped)
app.get('/api/reports/daily', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { date } = req.query;
    const targetDate = date || new Date(Date.now() + 7 * 3600 * 1000).toISOString().split('T')[0];

    const summary = await queryAll(
      `SELECT w.*, COALESCE(p.code, '(ถูกลบ)') as code, COALESCE(p.name, '[สินค้าถูกลบ]') as product_name, COALESCE(p.unit, '-') as unit,
              t.name as technician_name, COALESCE(u.name, u.username, '-') as operator_name, u.username as operator_username
       FROM withdrawals w
       LEFT JOIN products p ON w.product_id = p.id
       JOIN technicians t ON w.technician_id = t.id
       LEFT JOIN users u ON w.user_id = u.id
       WHERE w.project_id = ? AND ${dateExpr('w.created_at')} = ?
       ORDER BY w.created_at DESC`,
      [req.projectId, targetDate]
    );

    const byTechnician = await queryAll(
      `SELECT t.name, COUNT(*) as items, SUM(w.quantity) as total_qty
       FROM withdrawals w
       JOIN technicians t ON w.technician_id = t.id
       WHERE w.project_id = ? AND ${dateExpr('w.created_at')} = ?
       GROUP BY t.id, t.name ORDER BY total_qty DESC`,
      [req.projectId, targetDate]
    );

    res.json({ date: targetDate, project: { id: req.project.id, code: req.project.code, name: req.project.name }, withdrawals: summary, byTechnician });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/reports/overview — Comprehensive date-range report (project-scoped)
app.get('/api/reports/overview', requireWarehouseRole, resolveProjectContext(), async (req, res) => {
  try {
    const { startDate, endDate, type = 'all', technician_id, search } = req.query;

    const buildDateClause = (col, params) => {
      let clause = '';
      if (startDate) {
        clause += ` AND ${dateExpr(col)} >= ?`;
        params.push(startDate);
      }
      if (endDate) {
        clause += ` AND ${dateExpr(col)} <= ?`;
        params.push(endDate);
      }
      return clause;
    };

    // 1. Withdrawals
    const wParams = [req.projectId];
    let wSql = `
      SELECT
        w.id as record_id,
        'withdraw' as movement_type,
        w.created_at,
        COALESCE(p.code, '(ถูกลบ)') as code,
        COALESCE(p.name, '[สินค้าถูกลบ]') as product_name,
        COALESCE(p.unit, '') as unit,
        w.quantity,
        w.returned_quantity,
        w.technician_id,
        t.name as technician_name,
        t.emp_code as technician_emp_code,
        w.user_id as operator_id,
        COALESCE(u.name, u.username, '-') as operator_name,
        COALESCE(u.username, '-') as operator_username,
        w.note,
        w.id as withdrawal_id
      FROM withdrawals w
      LEFT JOIN products p ON w.product_id = p.id
      LEFT JOIN technicians t ON w.technician_id = t.id
      LEFT JOIN users u ON w.user_id = u.id
      WHERE w.project_id = ?
    `;
    wSql += buildDateClause('w.created_at', wParams);
    if (technician_id) {
      wSql += ' AND w.technician_id = ?';
      wParams.push(parseInt(technician_id, 10));
    }
    const withdrawals = await queryAll(wSql + ' ORDER BY w.created_at DESC', wParams);

    // 2. Stock-In & Returns (stock_in table: withdrawal_id IS NOT NULL => return from technician)
    const sParams = [req.projectId];
    let sSql = `
      SELECT
        s.id as record_id,
        CASE WHEN s.withdrawal_id IS NOT NULL THEN 'return' ELSE 'stock_in' END as movement_type,
        s.created_at,
        COALESCE(p.code, '(ถูกลบ)') as code,
        COALESCE(p.name, '[สินค้าถูกลบ]') as product_name,
        COALESCE(p.unit, '') as unit,
        s.quantity,
        NULL as returned_quantity,
        w.technician_id,
        t.name as technician_name,
        t.emp_code as technician_emp_code,
        s.user_id as operator_id,
        COALESCE(u.name, u.username, '-') as operator_name,
        COALESCE(u.username, '-') as operator_username,
        s.note,
        s.withdrawal_id
      FROM stock_in s
      LEFT JOIN products p ON s.product_id = p.id
      LEFT JOIN withdrawals w ON s.withdrawal_id = w.id
      LEFT JOIN technicians t ON w.technician_id = t.id
      LEFT JOIN users u ON s.user_id = u.id
      WHERE s.project_id = ?
    `;
    sSql += buildDateClause('s.created_at', sParams);
    if (technician_id) {
      sSql += ' AND w.technician_id = ?';
      sParams.push(parseInt(technician_id, 10));
    }
    const stockInAndReturns = await queryAll(sSql + ' ORDER BY s.created_at DESC', sParams);

    const returnsList = stockInAndReturns.filter(r => r.movement_type === 'return');
    const normalStockInList = stockInAndReturns.filter(r => r.movement_type === 'stock_in');

    // Merge & sort movements chronologically (newest first)
    let movements = [...withdrawals, ...stockInAndReturns];
    if (type && type !== 'all') {
      movements = movements.filter(m => m.movement_type === type);
    }
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      movements = movements.filter(m =>
        String(m.code || '').toLowerCase().includes(q) ||
        String(m.product_name || '').toLowerCase().includes(q) ||
        String(m.technician_name || '').toLowerCase().includes(q) ||
        String(m.operator_name || '').toLowerCase().includes(q) ||
        String(m.operator_username || '').toLowerCase().includes(q) ||
        String(m.note || '').toLowerCase().includes(q)
      );
    }
    movements.sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return tb - ta;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });

    // 3. Technician Summary in Date Range
    const techParams = [req.projectId];
    let techSql = `
      SELECT
        t.id,
        t.name,
        t.emp_code,
        COUNT(*) as items,
        COALESCE(SUM(w.quantity), 0) as total_qty,
        COALESCE(SUM(w.returned_quantity), 0) as returned_qty
      FROM withdrawals w
      JOIN technicians t ON w.technician_id = t.id
      WHERE w.project_id = ?
    `;
    techSql += buildDateClause('w.created_at', techParams);
    if (technician_id) {
      techSql += ' AND w.technician_id = ?';
      techParams.push(parseInt(technician_id, 10));
    }
    const byTechnician = await queryAll(techSql + ' GROUP BY t.id, t.name, t.emp_code ORDER BY total_qty DESC', techParams);

    // 4. Project Activity Logs in Date Range
    const logParams = [req.projectId];
    let logSql = `
      SELECT
        a.*,
        COALESCE(u.name, a.username, 'ระบบ') as user_display_name
      FROM activity_logs a
      LEFT JOIN users u ON a.user_id = u.id
      WHERE a.project_id = ?
    `;
    logSql += buildDateClause('a.created_at', logParams);
    if (search && search.trim()) {
      const q = `%${search.trim()}%`;
      logSql += ' AND (a.description LIKE ? OR a.username LIKE ? OR u.name LIKE ? OR a.action LIKE ? OR a.action_type LIKE ?)';
      logParams.push(q, q, q, q, q);
    }
    const activityLogs = await queryAll(logSql + ' ORDER BY a.created_at DESC LIMIT 500', logParams);

    res.json({
      project: { id: req.project.id, code: req.project.code, name: req.project.name },
      startDate: startDate || null,
      endDate: endDate || null,
      summary: {
        withdrawCount: withdrawals.length,
        withdrawQty: withdrawals.reduce((sum, w) => sum + (Number(w.quantity) || 0), 0),
        returnCount: returnsList.length,
        returnQty: returnsList.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0),
        stockInCount: normalStockInList.length,
        stockInQty: normalStockInList.reduce((sum, s) => sum + (Number(s.quantity) || 0), 0),
        activityCount: activityLogs.length,
        totalMovements: movements.length
      },
      byTechnician,
      movements,
      activityLogs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Activity Logs API (Admin Only — supports single project or 'all')
// ============================================

// GET /api/logs — Query activity logs with filters and pagination
app.get('/api/logs', requireAdmin, resolveProjectContext({ allowAllForAdmin: true }), async (req, res) => {
  try {
    const { action_type, search, date, page = 1, limit = 50 } = req.query;
    let whereSql = ' WHERE 1=1';
    const params = [];

    if (!req.allProjects && req.projectId) {
      whereSql += ' AND a.project_id = ?';
      params.push(req.projectId);
    }

    if (action_type && action_type !== 'ทั้งหมด') {
      whereSql += ' AND a.action_type = ?';
      params.push(action_type);
    }

    if (search) {
      whereSql += ' AND (a.description LIKE ? OR a.username LIKE ? OR a.action LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (date) {
      whereSql += ` AND ${dateExpr('a.created_at')} = ?`;
      params.push(date);
    }

    const totalRow = await queryOne(`SELECT COUNT(*) as total FROM activity_logs a${whereSql}`, params);
    const total = totalRow ? Number(totalRow.total) : 0;

    const offset = (parseInt(page, 10) - 1) * parseInt(limit, 10);
    const logs = await queryAll(
      `SELECT a.*, p.name as project_name, p.code as project_code
       FROM activity_logs a
       LEFT JOIN projects p ON a.project_id = p.id
       ${whereSql}
       ORDER BY a.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit, 10), offset]
    );

    res.json({
      data: logs,
      total,
      page: parseInt(page, 10),
      limit: parseInt(limit, 10),
      totalPages: Math.ceil(total / parseInt(limit, 10))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/logs/stats — Activity logs summary counts
app.get('/api/logs/stats', requireAdmin, resolveProjectContext({ allowAllForAdmin: true }), async (req, res) => {
  try {
    const scopeClause = !req.allProjects && req.projectId ? ' WHERE project_id = ?' : '';
    const scopeAnd = !req.allProjects && req.projectId ? ' AND project_id = ?' : '';
    const scopeParams = !req.allProjects && req.projectId ? [req.projectId] : [];

    const totalLogs = await queryOne(`SELECT COUNT(*) as count FROM activity_logs${scopeClause}`, scopeParams);
    const todayLogs = await queryOne(
      `SELECT COUNT(*) as count FROM activity_logs WHERE ${dateExpr('created_at')} = ${todayDateExpr()}${scopeAnd}`,
      scopeParams
    );
    const productLogs = await queryOne(
      `SELECT COUNT(*) as count FROM activity_logs WHERE action_type IN ('สินค้า', 'สต็อก', 'คืนสต๊อก')${scopeAnd}`,
      scopeParams
    );
    const userLogs = await queryOne(
      `SELECT COUNT(*) as count FROM activity_logs WHERE (action_type = 'ผู้ใช้งาน' OR action_type = 'ความปลอดภัย')${scopeAnd}`,
      scopeParams
    );

    res.json({
      total: totalLogs ? Number(totalLogs.count) : 0,
      today: todayLogs ? Number(todayLogs.count) : 0,
      product: productLogs ? Number(productLogs.count) : 0,
      user: userLogs ? Number(userLogs.count) : 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Housekeeping Daily Stock API (สต๊อกแม่บ้าน — Project-Scoped)
// ============================================

function getThailandTodayStr() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function isValidIsoDate(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

async function getHousekeepingDailyData(projectId, dateStr) {
  const itemsRaw = await queryAll(
    'SELECT * FROM housekeeping_items WHERE project_id = ? AND is_active = ? ORDER BY sort_order ASC, id ASC',
    [projectId, true]
  );

  const priorRows = await queryAll(
    `SELECT item_id, COALESCE(SUM(qty_in - qty_out), 0) AS prior_delta
     FROM housekeeping_daily_logs
     WHERE project_id = ? AND log_date < ?
     GROUP BY item_id`,
    [projectId, dateStr]
  );

  const dayRows = await queryAll(
    `SELECT item_id, qty_in, qty_out, note, updated_at
     FROM housekeeping_daily_logs
     WHERE project_id = ? AND log_date = ?`,
    [projectId, dateStr]
  );

  const priorMap = new Map(priorRows.map((r) => [Number(r.item_id), Number(r.prior_delta || 0)]));
  const dayMap = new Map(dayRows.map((r) => [Number(r.item_id), r]));

  let totalOpening = 0;
  let totalIn = 0;
  let totalOut = 0;
  let totalClosing = 0;
  let activeRows = 0;

  const items = itemsRaw.map((item) => {
    const idNum = Number(item.id);
    const priorDelta = priorMap.get(idNum) || 0;
    const dayLog = dayMap.get(idNum) || null;
    const openingBalance = Number(item.initial_balance || 0) + priorDelta;
    const qtyIn = Number(dayLog ? dayLog.qty_in : 0) || 0;
    const qtyOut = Number(dayLog ? dayLog.qty_out : 0) || 0;
    const closingBalance = openingBalance + qtyIn - qtyOut;
    const note = dayLog && dayLog.note ? String(dayLog.note) : '';
    const hasActivity = qtyIn > 0 || qtyOut > 0 || Boolean(note.trim());

    totalOpening += openingBalance;
    totalIn += qtyIn;
    totalOut += qtyOut;
    totalClosing += closingBalance;
    if (hasActivity) activeRows++;

    return {
      id: idNum,
      project_id: Number(item.project_id),
      sort_order: Number(item.sort_order || 0),
      code: item.code,
      name: item.name,
      unit: item.unit || '',
      initial_balance: Number(item.initial_balance || 0),
      opening_balance: openingBalance,
      qty_in: qtyIn,
      qty_out: qtyOut,
      closing_balance: closingBalance,
      note,
      has_activity: hasActivity,
      updated_at: dayLog ? dayLog.updated_at : item.updated_at
    };
  });

  return {
    items,
    summary: {
      total_items: items.length,
      total_opening: totalOpening,
      total_in: totalIn,
      total_out: totalOut,
      total_closing: totalClosing,
      active_rows: activeRows
    }
  };
}

async function getHousekeepingReportData(projectId, startDate, endDate, status = 'active') {
  const cleanStatus = ['active', 'in', 'out', 'all'].includes(status) ? status : 'active';

  const itemsRaw = await queryAll(
    `SELECT id, project_id, sort_order, code, name, unit, initial_balance, updated_at
     FROM housekeeping_items
     WHERE project_id = ? AND is_active = 1
     ORDER BY sort_order ASC, id ASC`,
    [projectId]
  );

  const priorRows = await queryAll(
    `SELECT item_id, COALESCE(SUM(qty_in - qty_out), 0) AS prior_delta
     FROM housekeeping_daily_logs
     WHERE project_id = ? AND log_date < ?
     GROUP BY item_id`,
    [projectId, startDate]
  );

  const rangeRows = await queryAll(
    `SELECT l.id, l.item_id, l.log_date, l.qty_in, l.qty_out, l.note, l.updated_at,
            i.code, i.name, i.unit, i.sort_order
     FROM housekeeping_daily_logs l
     JOIN housekeeping_items i ON i.id = l.item_id
     WHERE l.project_id = ? AND i.is_active = 1
       AND l.log_date >= ? AND l.log_date <= ?
     ORDER BY l.log_date DESC, i.sort_order ASC, i.id ASC`,
    [projectId, startDate, endDate]
  );

  const priorMap = new Map(priorRows.map((r) => [Number(r.item_id), Number(r.prior_delta || 0)]));
  const aggMap = new Map();

  const allMovements = [];
  for (const r of rangeRows) {
    const itemId = Number(r.item_id);
    const qtyIn = Number(r.qty_in || 0);
    const qtyOut = Number(r.qty_out || 0);
    const note = r.note ? String(r.note) : '';
    const prev = aggMap.get(itemId) || { total_in: 0, total_out: 0, active_days: 0, last_date: '' };
    prev.total_in += qtyIn;
    prev.total_out += qtyOut;
    if (qtyIn > 0 || qtyOut > 0 || note.trim()) {
      prev.active_days += 1;
      if (!prev.last_date || String(r.log_date) > prev.last_date) {
        prev.last_date = String(r.log_date);
      }
    }
    aggMap.set(itemId, prev);

    allMovements.push({
      id: Number(r.id),
      item_id: itemId,
      log_date: String(r.log_date),
      code: r.code,
      name: r.name,
      unit: r.unit || '',
      qty_in: qtyIn,
      qty_out: qtyOut,
      note,
      updated_at: r.updated_at
    });
  }

  const allItems = itemsRaw.map((item) => {
    const idNum = Number(item.id);
    const openingBalance = Number(item.initial_balance || 0) + (priorMap.get(idNum) || 0);
    const agg = aggMap.get(idNum) || { total_in: 0, total_out: 0, active_days: 0, last_date: '' };
    const closingBalance = openingBalance + agg.total_in - agg.total_out;
    return {
      id: idNum,
      sort_order: Number(item.sort_order || 0),
      code: item.code,
      name: item.name,
      unit: item.unit || '',
      opening_balance: openingBalance,
      total_in: agg.total_in,
      total_out: agg.total_out,
      closing_balance: closingBalance,
      active_days: agg.active_days,
      last_date: agg.last_date
    };
  });

  const filteredItems = allItems.filter((item) => {
    if (cleanStatus === 'in') return item.total_in > 0;
    if (cleanStatus === 'out') return item.total_out > 0;
    if (cleanStatus === 'active') return item.total_in > 0 || item.total_out > 0;
    return true;
  });

  const filteredMovements = allMovements.filter((m) => {
    if (cleanStatus === 'in') return m.qty_in > 0;
    if (cleanStatus === 'out') return m.qty_out > 0;
    if (cleanStatus === 'active') return m.qty_in > 0 || m.qty_out > 0;
    return m.qty_in > 0 || m.qty_out > 0 || Boolean(m.note.trim());
  });

  const totalIn = filteredItems.reduce((s, i) => s + i.total_in, 0);
  const totalOut = filteredItems.reduce((s, i) => s + i.total_out, 0);
  const totalClosing = filteredItems.reduce((s, i) => s + i.closing_balance, 0);

  return {
    start_date: startDate,
    end_date: endDate,
    status: cleanStatus,
    project_id: projectId,
    items: filteredItems,
    movements: filteredMovements,
    summary: {
      total_items: allItems.length,
      matched_items: filteredItems.length,
      total_in: totalIn,
      total_out: totalOut,
      total_closing: totalClosing,
      movement_count: filteredMovements.length
    }
  };
}

// GET /api/housekeeping/daily — Daily stock sheet with opening/in/out/closing
app.get('/api/housekeeping/daily', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const dateStr = req.query.date ? String(req.query.date).trim() : getThailandTodayStr();
    if (!isValidIsoDate(dateStr)) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)' });
    }

    const { items, summary } = await getHousekeepingDailyData(req.projectId, dateStr);

    res.json({
      date: dateStr,
      project_id: req.projectId,
      project: req.project ? { id: Number(req.project.id), code: req.project.code, name: req.project.name } : null,
      items,
      summary
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/housekeeping/daily — Save single or batch daily entries
app.put('/api/housekeeping/daily', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const body = req.body || {};
    const dateStr = body.date ? String(body.date).trim() : getThailandTodayStr();
    if (!isValidIsoDate(dateStr)) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)' });
    }

    let entries = [];
    if (Array.isArray(body.entries)) {
      entries = body.entries;
    } else if (body.item_id !== undefined && body.item_id !== null) {
      entries = [body];
    } else {
      return res.status(400).json({ error: 'กรุณาระบุรายการที่ต้องการบันทึก (entries หรือ item_id)' });
    }

    if (entries.length === 0) {
      return res.json({ ok: true, date: dateStr, updated_count: 0 });
    }

    const updatedCount = await runTransaction(async ({ queryOne: txQueryOne, exec: txExec }) => {
      let count = 0;

      for (const entry of entries) {
        const itemId = parseInt(entry.item_id, 10);
        if (Number.isNaN(itemId)) {
          const err = new Error('รหัสรายการสินค้า (item_id) ไม่ถูกต้อง');
          err.statusCode = 400;
          throw err;
        }

        const item = await txQueryOne(
          'SELECT id, initial_balance FROM housekeeping_items WHERE id = ? AND project_id = ? AND is_active = ?',
          [itemId, req.projectId, true]
        );
        if (!item) {
          const err = new Error(`ไม่พบรายการสต๊อกแม่บ้าน ID: ${itemId} ในโครงการนี้`);
          err.statusCode = 404;
          throw err;
        }

        const priorRow = await txQueryOne(
          `SELECT COALESCE(SUM(qty_in - qty_out), 0) AS prior_delta
           FROM housekeeping_daily_logs
           WHERE project_id = ? AND item_id = ? AND log_date < ?`,
          [req.projectId, itemId, dateStr]
        );

        const openingBalance = Number(item.initial_balance || 0) + Number(priorRow ? priorRow.prior_delta : 0);
        const qtyIn = Math.max(0, parseInt(entry.qty_in, 10) || 0);

        let qtyOut;
        if (entry.closing_balance !== undefined && entry.closing_balance !== null && String(entry.closing_balance).trim() !== '') {
          const closingVal = Math.max(0, parseInt(entry.closing_balance, 10) || 0);
          qtyOut = Math.max(0, (openingBalance + qtyIn) - closingVal);
        } else {
          qtyOut = Math.max(0, parseInt(entry.qty_out, 10) || 0);
        }

        const noteText = String(entry.note || '').trim().slice(0, 250);

        if (qtyIn === 0 && qtyOut === 0 && !noteText) {
          await txExec(
            'DELETE FROM housekeeping_daily_logs WHERE item_id = ? AND log_date = ?',
            [itemId, dateStr]
          );
        } else {
          await txExec(
            `INSERT INTO housekeeping_daily_logs (project_id, item_id, log_date, qty_in, qty_out, note, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT (item_id, log_date) DO UPDATE SET
               qty_in = excluded.qty_in,
               qty_out = excluded.qty_out,
               note = excluded.note,
               updated_by = excluded.updated_by,
               updated_at = CURRENT_TIMESTAMP`,
            [req.projectId, itemId, dateStr, qtyIn, qtyOut, noteText, req.user.id]
          );
        }
        count++;
      }

      return count;
    });

    broadcastRealtimeEvent({
      type: 'housekeeping_changed',
      projectId: req.projectId,
      meta: { date: dateStr, updated_count: updatedCount }
    });

    res.json({ ok: true, date: dateStr, updated_count: updatedCount });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

// POST /api/housekeeping/items — Add a new housekeeping item
app.post('/api/housekeeping/items', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const { code, name, unit = '', initial_balance = 0, sort_order } = req.body || {};
    const cleanCode = String(code || '').trim();
    const cleanName = String(name || '').trim();
    const cleanUnit = String(unit || '').trim();
    const initBal = parseInt(initial_balance, 10) || 0;

    if (!cleanCode || !cleanName) {
      return res.status(400).json({ error: 'กรุณาระบุรหัสสินค้าและชื่อรายการสินค้า' });
    }

    const existing = await queryOne(
      'SELECT * FROM housekeeping_items WHERE project_id = ? AND LOWER(code) = LOWER(?)',
      [req.projectId, cleanCode]
    );

    let nextSortOrder;
    if (sort_order !== undefined && sort_order !== null && String(sort_order).trim() !== '' && !Number.isNaN(parseInt(sort_order, 10))) {
      nextSortOrder = parseInt(sort_order, 10);
    } else {
      const maxRow = await queryOne(
        'SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM housekeeping_items WHERE project_id = ?',
        [req.projectId]
      );
      nextSortOrder = Number(maxRow ? maxRow.max_sort : 0) + 1;
    }

    let item;
    if (existing) {
      if (existing.is_active) {
        return res.status(409).json({ error: `รหัสสินค้า "${cleanCode}" มีอยู่แล้วในสต๊อกแม่บ้านของโครงการนี้` });
      }
      // Reactivate previously soft-deleted item with same code
      await runSql(
        `UPDATE housekeeping_items
         SET code = ?, name = ?, unit = ?, initial_balance = ?, sort_order = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND project_id = ?`,
        [cleanCode, cleanName, cleanUnit, initBal, nextSortOrder, true, existing.id, req.projectId]
      );
      item = await queryOne('SELECT * FROM housekeeping_items WHERE id = ?', [existing.id]);
    } else {
      const ins = await runSql(
        `INSERT INTO housekeeping_items (project_id, sort_order, code, name, unit, initial_balance, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [req.projectId, nextSortOrder, cleanCode, cleanName, cleanUnit, initBal, true]
      );
      item = await queryOne('SELECT * FROM housekeeping_items WHERE id = ?', [ins.lastId]);
    }

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'CREATE_HK_ITEM',
      actionType: 'สต๊อกแม่บ้าน',
      description: `เพิ่มรายการสต๊อกแม่บ้าน: [${cleanCode}] ${cleanName} (ยอดยกมา: ${initBal} ${cleanUnit})`,
      details: item,
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({
      type: 'housekeeping_changed',
      projectId: req.projectId,
      meta: { action: 'create_item', id: item.id }
    });

    res.status(201).json(item);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/housekeeping/items/:id — Update housekeeping item
app.put('/api/housekeeping/items/:id', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const itemId = parseInt(req.params.id, 10);
    const existing = await queryOne(
      'SELECT * FROM housekeeping_items WHERE id = ? AND project_id = ?',
      [itemId, req.projectId]
    );
    if (!existing) {
      return res.status(404).json({ error: 'ไม่พบรายการสต๊อกแม่บ้านที่ระบุ' });
    }

    const { code, name, unit, initial_balance, sort_order } = req.body || {};
    const nextCode = code !== undefined ? String(code).trim() : existing.code;
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextUnit = unit !== undefined ? String(unit).trim() : (existing.unit || '');
    const nextInitBal = initial_balance !== undefined && String(initial_balance).trim() !== ''
      ? (parseInt(initial_balance, 10) || 0)
      : Number(existing.initial_balance || 0);
    const nextSortOrder = sort_order !== undefined && String(sort_order).trim() !== ''
      ? (parseInt(sort_order, 10) || 0)
      : Number(existing.sort_order || 0);

    if (!nextCode || !nextName) {
      return res.status(400).json({ error: 'รหัสสินค้าและชื่อรายการสินค้าต้องไม่ว่าง' });
    }

    const dup = await queryOne(
      'SELECT id FROM housekeeping_items WHERE project_id = ? AND LOWER(code) = LOWER(?) AND id != ?',
      [req.projectId, nextCode, itemId]
    );
    if (dup) {
      return res.status(409).json({ error: `รหัสสินค้า "${nextCode}" ถูกใช้งานแล้วในโครงการนี้` });
    }

    await runSql(
      `UPDATE housekeeping_items
       SET code = ?, name = ?, unit = ?, initial_balance = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND project_id = ?`,
      [nextCode, nextName, nextUnit, nextInitBal, nextSortOrder, itemId, req.projectId]
    );

    const updated = await queryOne('SELECT * FROM housekeeping_items WHERE id = ?', [itemId]);

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'UPDATE_HK_ITEM',
      actionType: 'สต๊อกแม่บ้าน',
      description: `แก้ไขรายการสต๊อกแม่บ้าน: [${updated.code}] ${updated.name}`,
      details: { before: existing, after: updated },
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({
      type: 'housekeeping_changed',
      projectId: req.projectId,
      meta: { action: 'update_item', id: itemId }
    });

    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/housekeeping/items/:id — Soft-delete housekeeping item
app.delete('/api/housekeeping/items/:id', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const itemId = parseInt(req.params.id, 10);
    const existing = await queryOne(
      'SELECT * FROM housekeeping_items WHERE id = ? AND project_id = ?',
      [itemId, req.projectId]
    );
    if (!existing) {
      return res.status(404).json({ error: 'ไม่พบรายการสต๊อกแม่บ้านที่ต้องการลบ' });
    }

    await runSql(
      'UPDATE housekeeping_items SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND project_id = ?',
      [false, itemId, req.projectId]
    );

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'DELETE_HK_ITEM',
      actionType: 'สต๊อกแม่บ้าน',
      description: `ปิดใช้งานรายการสต๊อกแม่บ้าน: [${existing.code}] ${existing.name}`,
      details: existing,
      ip: getClientIp(req)
    });

    broadcastRealtimeEvent({
      type: 'housekeeping_changed',
      projectId: req.projectId,
      meta: { action: 'delete_item', id: itemId }
    });

    res.json({ ok: true, message: `ลบรายการ [${existing.code}] ${existing.name} สำเร็จ` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/housekeeping/copy-items — Copy item list from another accessible project
app.post('/api/housekeeping/copy-items', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const { source_project_id, reset_balance } = req.body || {};
    const sourceProjId = parseInt(source_project_id, 10);

    if (Number.isNaN(sourceProjId)) {
      return res.status(400).json({ error: 'กรุณาระบุโครงการต้นทาง (source_project_id)' });
    }
    if (sourceProjId === req.projectId) {
      return res.status(400).json({ error: 'โครงการต้นทางต้องไม่ใช่โครงการปัจจุบัน' });
    }

    // Verify user has access to source_project_id
    const sourceProj = await queryOne('SELECT * FROM projects WHERE id = ?', [sourceProjId]);
    if (!sourceProj) {
      return res.status(404).json({ error: 'ไม่พบโครงการต้นทางที่ระบุ' });
    }
    if (req.user.role !== 'admin') {
      const allowed = await queryOne(
        'SELECT project_id FROM user_projects WHERE user_id = ? AND project_id = ?',
        [req.user.id, sourceProjId]
      );
      if (!allowed) {
        return res.status(403).json({ error: 'คุณไม่มีสิทธิ์เข้าถึงโครงการต้นทางนี้', code: 'PROJECT_FORBIDDEN' });
      }
    }

    const shouldResetBalance = reset_balance !== false;

    const { copied, skipped } = await runTransaction(async ({ queryAll: txQueryAll, queryOne: txQueryOne, runSql: txRunSql }) => {
      const srcItems = await txQueryAll(
        'SELECT * FROM housekeeping_items WHERE project_id = ? AND is_active = ? ORDER BY sort_order ASC, id ASC',
        [sourceProjId, true]
      );

      const targetRows = await txQueryAll(
        'SELECT code FROM housekeeping_items WHERE project_id = ?',
        [req.projectId]
      );
      const existingCodes = new Set(targetRows.map((r) => String(r.code || '').trim().toLowerCase()));

      const maxRow = await txQueryOne(
        'SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM housekeeping_items WHERE project_id = ?',
        [req.projectId]
      );
      let nextSort = Number(maxRow ? maxRow.max_sort : 0);

      let copiedCount = 0;
      let skippedCount = 0;

      for (const src of srcItems) {
        const key = String(src.code || '').trim().toLowerCase();
        if (existingCodes.has(key)) {
          skippedCount++;
          continue;
        }
        nextSort++;
        const initBal = shouldResetBalance ? 0 : Number(src.initial_balance || 0);
        await txRunSql(
          `INSERT INTO housekeeping_items (project_id, sort_order, code, name, unit, initial_balance, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [req.projectId, nextSort, src.code, src.name, src.unit || '', initBal, true]
        );
        existingCodes.add(key);
        copiedCount++;
      }

      return { copied: copiedCount, skipped: skippedCount };
    });

    await logActivity({
      userId: req.user.id,
      username: req.user.username,
      projectId: req.projectId,
      action: 'COPY_HK_ITEMS',
      actionType: 'สต๊อกแม่บ้าน',
      description: `คัดลอกรายการสต๊อกแม่บ้านจากโครงการ [${sourceProj.code}] ${sourceProj.name}: คัดลอก ${copied} รายการ, ข้ามที่ซ้ำ ${skipped} รายการ`,
      details: { source_project_id: sourceProjId, reset_balance: shouldResetBalance, copied, skipped },
      ip: getClientIp(req)
    });

    if (copied > 0) {
      broadcastRealtimeEvent({
        type: 'housekeeping_changed',
        projectId: req.projectId,
        meta: { action: 'copy_items', copied, skipped }
      });
    }

    res.json({ ok: true, copied, skipped });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/housekeeping/export — Export daily stock sheet as UTF-8 BOM CSV
app.get('/api/housekeeping/export', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const dateStr = req.query.date ? String(req.query.date).trim() : getThailandTodayStr();
    if (!isValidIsoDate(dateStr)) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)' });
    }

    const { items } = await getHousekeepingDailyData(req.projectId, dateStr);

    const header = ['ลำดับ', 'รายการสินค้า', 'รหัสสินค้า', 'หน่วย', 'ยอดยกมา', 'รับเข้า', 'เบิกออก', 'คงเหลือ', 'วันที่เบิก', 'ผู้เบิก / หมายเหตุ'];
    const lines = [
      header.map(escapeCsvCell).join(','),
      ...items.map((item, idx) => [
        idx + 1,
        item.name,
        item.code,
        item.unit,
        item.opening_balance,
        item.qty_in,
        item.qty_out,
        item.closing_balance,
        item.has_activity ? dateStr : '',
        item.note || ''
      ].map(escapeCsvCell).join(','))
    ];

    const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const filename = `housekeeping-stock-${dateStr}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/housekeeping/report — Date-range & status-filtered report
app.get('/api/housekeeping/report', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const todayStr = getThailandTodayStr();
    const defaultStart = `${todayStr.slice(0, 7)}-01`;
    const startDate = req.query.start_date ? String(req.query.start_date).trim() : defaultStart;
    const endDate = req.query.end_date ? String(req.query.end_date).trim() : todayStr;
    const status = req.query.status ? String(req.query.status).trim().toLowerCase() : 'active';

    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)' });
    }
    if (startDate > endDate) {
      return res.status(400).json({ error: 'วันที่เริ่มต้นต้องไม่มากกว่าวันที่สิ้นสุด' });
    }

    const report = await getHousekeepingReportData(req.projectId, startDate, endDate, status);
    res.json(report);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/housekeeping/report/export — Export date-range report as UTF-8 BOM CSV
app.get('/api/housekeeping/report/export', requireHousekeepingRole, resolveProjectContext(), async (req, res) => {
  try {
    const todayStr = getThailandTodayStr();
    const defaultStart = `${todayStr.slice(0, 7)}-01`;
    const startDate = req.query.start_date ? String(req.query.start_date).trim() : defaultStart;
    const endDate = req.query.end_date ? String(req.query.end_date).trim() : todayStr;
    const status = req.query.status ? String(req.query.status).trim().toLowerCase() : 'active';
    const view = req.query.view === 'detail' ? 'detail' : 'summary';

    if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)' });
    }
    if (startDate > endDate) {
      return res.status(400).json({ error: 'วันที่เริ่มต้นต้องไม่มากกว่าวันที่สิ้นสุด' });
    }

    const report = await getHousekeepingReportData(req.projectId, startDate, endDate, status);
    let lines;
    if (view === 'detail') {
      const header = ['ลำดับ', 'วันที่', 'รหัสสินค้า', 'รายการสินค้า', 'หน่วย', 'รับเข้า', 'เบิกออก', 'ผู้เบิก / หมายเหตุ'];
      lines = [
        header.map(escapeCsvCell).join(','),
        ...report.movements.map((m, idx) => [
          idx + 1,
          m.log_date,
          m.code,
          m.name,
          m.unit,
          m.qty_in,
          m.qty_out,
          m.note || ''
        ].map(escapeCsvCell).join(','))
      ];
    } else {
      const header = ['ลำดับ', 'รหัสสินค้า', 'รายการสินค้า', 'หน่วย', 'ยอดยกมา ณ วันเริ่มต้น', 'รวมรับเข้า', 'รวมเบิกออก', 'คงเหลือ ณ วันสิ้นสุด', 'วันที่มีความเคลื่อนไหว'];
      lines = [
        header.map(escapeCsvCell).join(','),
        ...report.items.map((item, idx) => [
          idx + 1,
          item.code,
          item.name,
          item.unit,
          item.opening_balance,
          item.total_in,
          item.total_out,
          item.closing_balance,
          item.active_days
        ].map(escapeCsvCell).join(','))
      ];
    }

    const csvContent = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const filename = `housekeeping-report-${startDate}_to_${endDate}-${view}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// Fallback: serve index.html for SPA-like navigation
// ============================================
app.get('*', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ============================================
// Start / Stop Server
// ============================================
let httpServer = null;

function listenOnPort(port, host) {
  return new Promise((resolve, reject) => {
    const srv = app.listen(port, host);
    srv.once('listening', () => resolve(srv));
    srv.once('error', (err) => reject(err));
  });
}

async function startServer(options = {}) {
  if (httpServer) {
    const addr = httpServer.address();
    return { server: httpServer, port: addr.port, url: `http://127.0.0.1:${addr.port}` };
  }

  const preferredPort = options.port !== undefined ? options.port : PORT;
  const host = options.host || '0.0.0.0';
  const allowFallbackPort = options.allowFallbackPort !== false;

  await initializeDb();

  try {
    httpServer = await listenOnPort(preferredPort, host);
  } catch (err) {
    if (err.code === 'EADDRINUSE' && allowFallbackPort && preferredPort !== 0) {
      console.warn(`⚠️ Port ${preferredPort} is in use, switching to an available port...`);
      httpServer = await listenOnPort(0, host);
    } else {
      throw err;
    }
  }

  const actualPort = httpServer.address().port;
  console.log(`🚀 ระบบจัดการคลังสินค้าเริ่มทำงานแล้ว`);
  console.log(`📦 เปิดเบราว์เซอร์ไปที่: http://localhost:${actualPort} (เครื่องนี้)`);
  console.log(`🌐 หรือเข้าจากเครื่องอื่นผ่าน IP ของเครื่องนี้ เช่น http://192.168.X.X:${actualPort}`);

  return {
    server: httpServer,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`
  };
}

function stopServer() {
  return new Promise((resolve) => {
    let finished = false;
    const finish = async () => {
      if (finished) return;
      finished = true;
      try {
        await closeDb();
      } catch (err) {
        console.error('Error closing DB:', err);
      }
      dbReady = false;
      resolve();
    };

    if (!httpServer) {
      finish();
      return;
    }

    const srv = httpServer;
    httpServer = null;

    // Immediately close keep-alive sockets so shutdown never hangs
    if (typeof srv.closeAllConnections === 'function') {
      srv.closeAllConnections();
    }

    srv.close(() => {
      finish();
    });

    // Safety timeout in case a socket lingers
    setTimeout(finish, 1500).unref();
  });
}

if (require.main === module) {
  startServer({ allowFallbackPort: false }).catch((err) => {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
  });

  process.on('SIGINT', async () => {
    console.log('\n🔄 กำลังปิดระบบ...');
    await stopServer();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await stopServer();
    process.exit(0);
  });
}

module.exports = { app, startServer, stopServer, getUploadsProductsDir };
