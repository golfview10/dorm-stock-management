/**
 * Migrate Stock Management SQLite data & product images to Supabase (PostgreSQL + Storage).
 *
 * Features:
 * - Multi-Project schema support (`projects`, `user_projects`, `shared_product_images`, `project_id`, `technician_id`)
 * - Optional WebP image compression (max 800x800, quality 80) via `sharp` (graceful fallback if unavailable)
 * - SHA-256 content-hash deduplication across products before uploading to Supabase Storage
 *
 * Usage:
 *   node scripts/migrate-to-supabase.js               # Clean seed (build/seed/stock.db: MAIN project + products + admin)
 *   node scripts/migrate-to-supabase.js --full        # Full DB (database/stock.db: all tables)
 *   node scripts/migrate-to-supabase.js --reset       # Truncate Supabase tables before importing
 *   node scripts/migrate-to-supabase.js --skip-images # Migrate DB rows only (skip Storage upload)
 *   node scripts/migrate-to-supabase.js --no-compress # Upload original image format without WebP compression
 */
try {
  require('dotenv').config();
} catch (_) {}

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const initSqlJs = require('sql.js');
const { Pool } = require('pg');
const { createClient } = require('@supabase/supabase-js');
const { loadDbConfig, DEFAULT_STORAGE_BUCKET } = require('../database/config');

let sharp = null;
try {
  sharp = require('sharp');
} catch (err) {
  console.warn('⚠️  sharp is not available — will upload original image buffers without WebP compression:', err.message);
}

const ROOT = path.join(__dirname, '..');
const SEED_DB = path.join(ROOT, 'build', 'seed', 'stock.db');
const SEED_UPLOADS = path.join(ROOT, 'build', 'seed', 'uploads', 'products');
const FULL_DB = path.join(ROOT, 'database', 'stock.db');
const FULL_UPLOADS = path.join(ROOT, 'public', 'uploads', 'products');

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif'
};

function inferMimeType(filename) {
  return MIME_BY_EXT[path.extname(String(filename || '')).toLowerCase()] || 'application/octet-stream';
}

function normalizeMatchKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeSha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toBool(val, defaultVal = true) {
  if (val === null || val === undefined) return defaultVal;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (['0', 'false', 'f', 'no', 'n'].includes(s)) return false;
  if (['1', 'true', 't', 'yes', 'y'].includes(s)) return true;
  return defaultVal;
}

function toTimestamp(val) {
  if (!val) return new Date().toISOString();
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    return s.replace(' ', 'T') + 'Z';
  }
  return s;
}

function sqliteTableExists(db, tableName) {
  const stmt = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?");
  stmt.bind([tableName]);
  const exists = stmt.step();
  stmt.free();
  return exists;
}

function readAllSqliteRows(db, tableName, orderBy = 'id ASC') {
  if (!sqliteTableExists(db, tableName)) return [];
  const rows = [];
  const stmt = db.prepare(`SELECT * FROM ${tableName}${orderBy ? ` ORDER BY ${orderBy}` : ''}`);
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function findLocalImagePath(filename, uploadDirs) {
  for (const dir of uploadDirs) {
    const candidate = path.join(dir, filename);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Prepares product image buffers: optional WebP compression (max 800x800, quality 80)
 * + SHA-256 deduplication across all products.
 */
async function prepareOptimizedImages({ products, uploadDirs, compress }) {
  const useSharp = Boolean(compress && sharp);
  const hashToCanonical = new Map(); // sha256 -> { filename, mediaUrl, buffer, contentType, fileSize, matchCode, matchName }
  const origFileToCanonical = new Map(); // original basename -> canonical entry

  let totalRawBytes = 0;
  let totalOptimizedBytes = 0;
  let deduplicatedCount = 0;
  let missingLocal = 0;

  for (const p of products) {
    const rawUrl = String(p.image_url || '').trim();
    if (!rawUrl || /^https?:\/\//i.test(rawUrl)) continue;

    const origName = path.basename(rawUrl);
    if (!origName) continue;

    if (origFileToCanonical.has(origName)) {
      deduplicatedCount++;
      continue;
    }

    const localPath = findLocalImagePath(origName, uploadDirs);
    if (!localPath) {
      missingLocal++;
      continue;
    }

    const rawBuffer = fs.readFileSync(localPath);
    totalRawBytes += rawBuffer.length;

    let outBuffer = rawBuffer;
    let outFilename = origName;
    let outContentType = inferMimeType(origName);

    const ext = path.extname(origName).toLowerCase();
    const isCompressible = useSharp && !['.svg', '.gif'].includes(ext);

    if (isCompressible) {
      try {
        outBuffer = await sharp(rawBuffer)
          .rotate()
          .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer();
        const base = path.basename(origName, ext);
        outFilename = `${base}.webp`;
        outContentType = 'image/webp';
      } catch (err) {
        console.warn(`⚠️  sharp failed on "${origName}", using original:`, err.message);
        outBuffer = rawBuffer;
        outFilename = origName;
        outContentType = inferMimeType(origName);
      }
    }

    const hash = computeSha256(outBuffer);
    if (hashToCanonical.has(hash)) {
      const existing = hashToCanonical.get(hash);
      origFileToCanonical.set(origName, existing);
      deduplicatedCount++;
      continue;
    }

    totalOptimizedBytes += outBuffer.length;
    const entry = {
      filename: outFilename,
      mediaUrl: `/api/media/products/${encodeURIComponent(outFilename)}`,
      buffer: outBuffer,
      contentType: outContentType,
      contentHash: hash,
      fileSize: outBuffer.length,
      matchCode: normalizeMatchKey(p.code) || null,
      matchName: normalizeMatchKey(p.name) || null
    };
    hashToCanonical.set(hash, entry);
    origFileToCanonical.set(origName, entry);
  }

  return {
    uniqueEntries: Array.from(hashToCanonical.values()),
    origFileToCanonical,
    stats: {
      uniqueFiles: hashToCanonical.size,
      deduplicatedCount,
      missingLocal,
      totalRawBytes,
      totalOptimizedBytes,
      compressedWithSharp: useSharp
    }
  };
}

async function listExistingBucketFiles(supabase, bucket) {
  const existing = new Set();
  let offset = 0;
  const pageSize = 1000;

  while (true) {
    const { data, error } = await supabase.storage.from(bucket).list('', {
      limit: pageSize,
      offset,
      sortBy: { column: 'name', order: 'asc' }
    });
    if (error) {
      throw new Error(`ไม่สามารถอ่านรายการไฟล์ใน bucket "${bucket}" ได้: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    for (const item of data) {
      if (item && item.name) existing.add(item.name);
    }
    if (data.length < pageSize) break;
    offset += data.length;
  }

  return existing;
}

async function uploadEntriesParallel({ supabase, bucket, entries, concurrency = 10 }) {
  const existing = await listExistingBucketFiles(supabase, bucket);
  console.log(`☁️  Supabase Storage "${bucket}" currently has ${existing.size} file(s).`);

  const queue = [];
  let skipped = 0;

  for (const entry of entries) {
    if (existing.has(entry.filename)) {
      skipped++;
      continue;
    }
    queue.push(entry);
  }

  console.log(`📦 Unique images to upload: ${queue.length} (skipped existing: ${skipped})`);

  let uploaded = 0;
  let failed = 0;
  const errors = [];
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= queue.length) break;
      const entry = queue[idx];
      try {
        const { error } = await supabase.storage.from(bucket).upload(entry.filename, entry.buffer, {
          contentType: entry.contentType,
          cacheControl: '31536000',
          upsert: true
        });
        if (error) {
          failed++;
          errors.push({ filename: entry.filename, error: error.message });
        } else {
          uploaded++;
          if (uploaded % 100 === 0 || uploaded === queue.length) {
            console.log(`   ⬆️  Uploaded ${uploaded}/${queue.length} images...`);
          }
        }
      } catch (err) {
        failed++;
        errors.push({ filename: entry.filename, error: err.message });
      }
    }
  }

  const workers = [];
  const workerCount = Math.min(concurrency, Math.max(1, queue.length));
  for (let i = 0; i < workerCount; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  return {
    totalUnique: entries.length,
    uploaded,
    skipped,
    failed,
    errors
  };
}

async function resetSequences(client) {
  const tables = [
    'projects',
    'products',
    'shared_product_images',
    'technicians',
    'users',
    'withdrawals',
    'stock_in',
    'activity_logs'
  ];
  for (const table of tables) {
    await client.query(
      `SELECT setval(
         pg_get_serial_sequence('public.${table}', 'id'),
         COALESCE((SELECT MAX(id) FROM public.${table}), 1),
         (SELECT COUNT(*) > 0 FROM public.${table})
       )`
    );
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const isFull = args.has('--full');
  const shouldReset = args.has('--reset');
  const skipImages = args.has('--skip-images');
  const noCompress = args.has('--no-compress');

  const cfg = loadDbConfig();
  const databaseUrl = (process.env.DATABASE_URL || cfg.databaseUrl || '').trim();
  const supabaseUrl = (process.env.SUPABASE_URL || cfg.supabaseUrl || '').trim().replace(/\/+$/, '');
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_KEY || cfg.supabaseServiceKey || '').trim();
  const storageBucket = (process.env.SUPABASE_STORAGE_BUCKET || cfg.storageBucket || DEFAULT_STORAGE_BUCKET).trim();

  if (!databaseUrl) {
    console.error('❌ Missing DATABASE_URL. Set DATABASE_URL in .env or database/db-config.json first.');
    process.exit(1);
  }

  let sourceDbPath = isFull ? FULL_DB : SEED_DB;
  if (!isFull && !fs.existsSync(SEED_DB)) {
    console.log('ℹ️  build/seed/stock.db not found — running scripts/prepare-seed.js first...');
    execFileSync(process.execPath, [path.join(__dirname, 'prepare-seed.js')], {
      cwd: ROOT,
      stdio: 'inherit'
    });
  }

  if (!fs.existsSync(sourceDbPath)) {
    console.error(`❌ Source SQLite database not found: ${sourceDbPath}`);
    process.exit(1);
  }

  console.log(`📂 Source SQLite DB: ${sourceDbPath} (${isFull ? 'FULL mode' : 'CLEAN SEED mode'})`);

  const wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
  const SQL = await initSqlJs({ wasmBinary });
  const sqliteDb = new SQL.Database(fs.readFileSync(sourceDbPath));

  const projects = readAllSqliteRows(sqliteDb, 'projects');
  const users = readAllSqliteRows(sqliteDb, 'users');
  const products = readAllSqliteRows(sqliteDb, 'products');
  const technicians = isFull ? readAllSqliteRows(sqliteDb, 'technicians') : [];
  const userProjects = isFull ? readAllSqliteRows(sqliteDb, 'user_projects', '') : [];
  const withdrawals = isFull ? readAllSqliteRows(sqliteDb, 'withdrawals') : [];
  const stockIn = isFull ? readAllSqliteRows(sqliteDb, 'stock_in') : [];
  const activityLogs = isFull ? readAllSqliteRows(sqliteDb, 'activity_logs') : [];

  sqliteDb.close();

  // Prepare optimized & deduplicated product images
  const uploadDirs = isFull ? [FULL_UPLOADS, SEED_UPLOADS] : [SEED_UPLOADS, FULL_UPLOADS];
  const preparedImages = await prepareOptimizedImages({
    products,
    uploadDirs,
    compress: !noCompress
  });

  console.log('📊 Source row counts:', {
    projects: Math.max(projects.length, 1),
    users: users.length,
    products: products.length,
    technicians: technicians.length,
    user_projects: userProjects.length,
    withdrawals: withdrawals.length,
    stock_in: stockIn.length,
    activity_logs: activityLogs.length
  });
  console.log('🖼️  Image optimization & dedup:', {
    uniqueImages: preparedImages.stats.uniqueFiles,
    deduplicated: preparedImages.stats.deduplicatedCount,
    missingLocal: preparedImages.stats.missingLocal,
    rawMB: (preparedImages.stats.totalRawBytes / (1024 * 1024)).toFixed(2),
    optimizedMB: (preparedImages.stats.totalOptimizedBytes / (1024 * 1024)).toFixed(2),
    webpCompressed: preparedImages.stats.compressedWithSharp
  });

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: 15000,
    ssl: /sslmode=disable/i.test(databaseUrl) ? false : { rejectUnauthorized: false }
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (shouldReset) {
      console.log('🧹 Truncating target tables (--reset)...');
      await client.query(
        `TRUNCATE TABLE
           public.activity_logs,
           public.stock_in,
           public.withdrawals,
           public.user_projects,
           public.shared_product_images,
           public.products,
           public.technicians,
           public.users,
           public.projects
         RESTART IDENTITY CASCADE`
      );
    }

    // 1. Projects (always ensure MAIN id=1 exists)
    const projectRows = projects.length > 0
      ? projects
      : [{ id: 1, code: 'MAIN', name: 'คลังกลาง', description: 'คลังสินค้ากลาง (โครงการเริ่มต้น)', is_active: 1, is_default: 1 }];
    console.log(`🏢 Migrating ${projectRows.length} project(s)...`);
    for (const pr of projectRows) {
      await client.query(
        `INSERT INTO public.projects (id, code, name, description, is_active, is_default, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (code) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           is_active = EXCLUDED.is_active,
           is_default = EXCLUDED.is_default,
           updated_at = EXCLUDED.updated_at`,
        [
          pr.id,
          pr.code,
          pr.name,
          pr.description || null,
          toBool(pr.is_active, true),
          toBool(pr.is_default, pr.id === 1),
          toTimestamp(pr.created_at),
          toTimestamp(pr.updated_at || pr.created_at)
        ]
      );
    }

    // 2. Technicians (full mode — insert before users so users.technician_id FK is valid)
    if (technicians.length > 0) {
      console.log(`🔧 Migrating ${technicians.length} technician(s)...`);
      for (const t of technicians) {
        await client.query(
          `INSERT INTO public.technicians (id, project_id, emp_code, name, department, is_active, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (id) DO UPDATE SET
             project_id = EXCLUDED.project_id,
             emp_code = EXCLUDED.emp_code,
             name = EXCLUDED.name,
             department = EXCLUDED.department,
             is_active = EXCLUDED.is_active`,
          [t.id, t.project_id || 1, t.emp_code || null, t.name, t.department || '', toBool(t.is_active, true), toTimestamp(t.created_at)]
        );
      }
    }

    // 3. Users
    console.log(`👤 Migrating ${users.length} user(s)...`);
    for (const u of users) {
      const techId = isFull && u.technician_id ? u.technician_id : null;
      await client.query(
        `INSERT INTO public.users (id, username, password_hash, name, role, technician_id, security_question, security_answer, is_active, is_setup_complete, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (username) DO UPDATE SET
           password_hash = EXCLUDED.password_hash,
           name = EXCLUDED.name,
           role = EXCLUDED.role,
           technician_id = EXCLUDED.technician_id,
           security_question = EXCLUDED.security_question,
           security_answer = EXCLUDED.security_answer,
           is_active = EXCLUDED.is_active,
           is_setup_complete = EXCLUDED.is_setup_complete`,
        [
          u.id,
          u.username,
          u.password_hash,
          u.name,
          u.role || 'staff',
          techId,
          u.security_question || null,
          u.security_answer || null,
          toBool(u.is_active, true),
          toBool(u.is_setup_complete, false),
          toTimestamp(u.created_at)
        ]
      );
    }

    // 4. User Projects (full mode)
    if (userProjects.length > 0) {
      console.log(`🔐 Migrating ${userProjects.length} user_projects assignment(s)...`);
      for (const up of userProjects) {
        await client.query(
          `INSERT INTO public.user_projects (user_id, project_id, assigned_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id, project_id) DO NOTHING`,
          [up.user_id, up.project_id || 1, toTimestamp(up.assigned_at)]
        );
      }
    }

    // 5. Shared Product Images catalog
    if (preparedImages.uniqueEntries.length > 0) {
      console.log(`🖼️  Migrating ${preparedImages.uniqueEntries.length} shared_product_images record(s)...`);
      const IMG_BATCH = 100;
      for (let i = 0; i < preparedImages.uniqueEntries.length; i += IMG_BATCH) {
        const batch = preparedImages.uniqueEntries.slice(i, i + IMG_BATCH);
        const values = [];
        const placeholders = [];
        let pIdx = 1;
        for (const e of batch) {
          placeholders.push(`($${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++})`);
          values.push(e.filename, e.mediaUrl, e.contentHash, e.matchCode, e.matchName, e.fileSize);
        }
        await client.query(
          `INSERT INTO public.shared_product_images (filename, image_url, content_hash, match_code, match_name, file_size)
           VALUES ${placeholders.join(', ')}
           ON CONFLICT (filename) DO UPDATE SET
             image_url = EXCLUDED.image_url,
             content_hash = EXCLUDED.content_hash,
             match_code = COALESCE(EXCLUDED.match_code, shared_product_images.match_code),
             match_name = COALESCE(EXCLUDED.match_name, shared_product_images.match_name),
             file_size = EXCLUDED.file_size`,
          values
        );
      }
    }

    // 6. Products (batched inserts of 100 rows, ON CONFLICT (project_id, code))
    console.log(`📦 Migrating ${products.length} product(s)...`);
    const BATCH_SIZE = 100;
    for (let i = 0; i < products.length; i += BATCH_SIZE) {
      const batch = products.slice(i, i + BATCH_SIZE);
      const values = [];
      const placeholders = [];
      let pIdx = 1;

      for (const p of batch) {
        let mediaUrl = null;
        const rawUrl = String(p.image_url || '').trim();
        if (rawUrl) {
          if (/^https?:\/\//i.test(rawUrl)) {
            mediaUrl = rawUrl;
          } else {
            const origName = path.basename(rawUrl);
            const canonical = preparedImages.origFileToCanonical.get(origName);
            mediaUrl = canonical ? canonical.mediaUrl : `/api/media/products/${encodeURIComponent(origName)}`;
          }
        }

        placeholders.push(
          `($${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++}, $${pIdx++})`
        );
        values.push(
          p.id,
          p.project_id || 1,
          p.code,
          p.barcode || null,
          p.name,
          Number(p.quantity) || 0,
          p.unit || '',
          p.category || 'อื่นๆ',
          Number(p.min_stock) || 0,
          mediaUrl,
          toBool(p.is_active, true),
          toTimestamp(p.created_at),
          toTimestamp(p.updated_at || p.created_at)
        );
      }

      await client.query(
        `INSERT INTO public.products (id, project_id, code, barcode, name, quantity, unit, category, min_stock, image_url, is_active, created_at, updated_at)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (project_id, code) DO UPDATE SET
           barcode = EXCLUDED.barcode,
           name = EXCLUDED.name,
           quantity = EXCLUDED.quantity,
           unit = EXCLUDED.unit,
           category = EXCLUDED.category,
           min_stock = EXCLUDED.min_stock,
           image_url = EXCLUDED.image_url,
           is_active = EXCLUDED.is_active,
           updated_at = EXCLUDED.updated_at`,
        values
      );
    }

    // 7. Withdrawals (full mode)
    if (withdrawals.length > 0) {
      console.log(`📤 Migrating ${withdrawals.length} withdrawal(s)...`);
      for (const w of withdrawals) {
        await client.query(
          `INSERT INTO public.withdrawals (id, project_id, product_id, technician_id, user_id, quantity, returned_quantity, note, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            w.id,
            w.project_id || 1,
            w.product_id || null,
            w.technician_id,
            w.user_id || null,
            Number(w.quantity) || 1,
            Number(w.returned_quantity) || 0,
            w.note || '',
            toTimestamp(w.created_at)
          ]
        );
      }
    }

    // 8. Stock In (full mode)
    if (stockIn.length > 0) {
      console.log(`📥 Migrating ${stockIn.length} stock_in record(s)...`);
      for (const s of stockIn) {
        await client.query(
          `INSERT INTO public.stock_in (id, project_id, product_id, user_id, withdrawal_id, quantity, note, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (id) DO NOTHING`,
          [
            s.id,
            s.project_id || 1,
            s.product_id || null,
            s.user_id || null,
            s.withdrawal_id || null,
            Number(s.quantity) || 1,
            s.note || '',
            toTimestamp(s.created_at)
          ]
        );
      }
    }

    // 9. Activity Logs (full mode)
    if (activityLogs.length > 0) {
      console.log(`📝 Migrating ${activityLogs.length} activity log(s)...`);
      for (const a of activityLogs) {
        await client.query(
          `INSERT INTO public.activity_logs (id, project_id, user_id, username, action, action_type, description, details, ip_address, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (id) DO NOTHING`,
          [
            a.id,
            a.project_id || 1,
            a.user_id || null,
            a.username || 'ระบบ',
            a.action,
            a.action_type || 'ทั่วไป',
            a.description || '',
            a.details || null,
            a.ip_address || null,
            toTimestamp(a.created_at)
          ]
        );
      }
    }

    // Reset IDENTITY sequences
    console.log('🔢 Resetting PostgreSQL IDENTITY sequences...');
    await resetSequences(client);

    await client.query('COMMIT');
    console.log('✅ PostgreSQL data migration committed.');

    // Verify final row counts
    const expected = {
      projects: projectRows.length,
      users: users.length,
      products: products.length,
      shared_product_images: preparedImages.uniqueEntries.length,
      technicians: technicians.length,
      withdrawals: withdrawals.length,
      stock_in: stockIn.length,
      activity_logs: activityLogs.length
    };

    const actual = {};
    let allMatched = true;
    for (const table of Object.keys(expected)) {
      const res = await client.query(`SELECT COUNT(*)::int AS c FROM public.${table}`);
      actual[table] = res.rows[0].c;
      if (actual[table] < expected[table]) {
        allMatched = false;
      }
    }

    console.log('🔍 Row count verification:');
    for (const table of Object.keys(expected)) {
      const ok = actual[table] >= expected[table];
      console.log(`   ${ok ? '✅' : '❌'} ${table}: source=${expected[table]}, supabase=${actual[table]}`);
    }

    if (!allMatched) {
      throw new Error('Row count verification failed: one or more tables in Supabase have fewer rows than source.');
    }
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
    await pool.end();
  }

  // Upload unique optimized product images to Supabase Storage
  if (skipImages) {
    console.log('⏭️  Skipping image upload (--skip-images).');
    return;
  }

  if (preparedImages.uniqueEntries.length === 0) {
    console.log('ℹ️  No product images to upload.');
    return;
  }

  if (!supabaseUrl || !supabaseServiceKey) {
    console.warn('⚠️  SUPABASE_URL or SUPABASE_SERVICE_KEY is not set — skipping Storage image upload.');
    console.warn('    Set both in .env (or db-config.json) and re-run this script to upload product images.');
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const imgResult = await uploadEntriesParallel({
    supabase,
    bucket: storageBucket,
    entries: preparedImages.uniqueEntries,
    concurrency: 10
  });

  console.log('✅ Image migration summary:', {
    totalUnique: imgResult.totalUnique,
    uploaded: imgResult.uploaded,
    skippedExisting: imgResult.skipped,
    failed: imgResult.failed
  });

  if (imgResult.failed > 0) {
    console.error('❌ Some images failed to upload (first 10):', imgResult.errors.slice(0, 10));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ Migration failed:', err.message || err);
  process.exit(1);
});
