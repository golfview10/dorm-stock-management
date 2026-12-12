const { Pool, types } = require('pg');
const { extractDbHost, isCloudHosted } = require('../config');

// Parse BIGINT (oid 20) as JS integer so COUNT(*), SUM(...), and id match SQLite behavior
types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));

const BOOL_COLUMNS = new Set(['is_active', 'is_setup_complete', 'is_default']);

let pool = null;
let activeUrl = '';
let connected = false;

function buildSslOption(databaseUrl) {
  if (!databaseUrl) return { rejectUnauthorized: false };
  if (/sslmode=disable/i.test(databaseUrl)) return false;
  return { rejectUnauthorized: false };
}

function coerceBoolean(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (s === '' || s === 'null') return null;
  if (['1', 'true', 't', 'yes', 'y'].includes(s)) return true;
  if (['0', 'false', 'f', 'no', 'n'].includes(s)) return false;
  return Boolean(val);
}

/**
 * Finds 0-based placeholder indices that correspond to boolean columns
 * so callers passing 0/1 or true/false both work seamlessly in PostgreSQL.
 */
function detectBooleanParamIndices(sql) {
  const boolIndices = new Set();

  // Check INSERT INTO table (col1, col2, ...) VALUES (?, ?, ...)
  const insertMatch = sql.match(/INSERT\s+INTO\s+[\w."]+\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
  if (insertMatch) {
    const cols = insertMatch[1].split(',').map((c) => c.trim().replace(/["`]/g, '').toLowerCase());
    const vals = insertMatch[2].split(',').map((v) => v.trim());
    let paramIdx = 0;
    for (let i = 0; i < vals.length; i++) {
      if (vals[i] === '?') {
        if (cols[i] && BOOL_COLUMNS.has(cols[i])) {
          boolIndices.add(paramIdx);
        }
        paramIdx++;
      } else {
        const extraQ = (vals[i].match(/\?/g) || []).length;
        paramIdx += extraQ;
      }
    }
    return boolIndices;
  }

  // Scan placeholders for `is_active = ?`, `is_setup_complete = ?`, `is_default = ?`, `COALESCE(?, is_active)`
  let idx = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inSingle) {
      if (ch === "'" && sql[i + 1] === "'") {
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '?') {
      const before = sql.slice(Math.max(0, i - 40), i);
      const after = sql.slice(i + 1, Math.min(sql.length, i + 40));
      if (
        /\b(?:is_active|is_setup_complete|is_default)\s*(?:=|!=|<>)\s*$/i.test(before) ||
        (/COALESCE\s*\(\s*$/i.test(before) && /^\s*,\s*(?:[\w.]+\.)?(?:is_active|is_setup_complete|is_default)\b/i.test(after))
      ) {
        boolIndices.add(idx);
      }
      idx++;
    }
  }

  return boolIndices;
}

/**
 * Translates SQLite-style SQL & `?` placeholders into PostgreSQL `$1, $2, ...`.
 * Safely skips string literals ('...') and quoted identifiers ("...").
 */
function translateSqlAndParams(sql, params = [], options = {}) {
  const boolIndices = detectBooleanParamIndices(sql);

  let out = '';
  let paramNum = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inSingle) {
      out += ch;
      if (ch === "'" && sql[i + 1] === "'") {
        out += sql[i + 1];
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '?') {
      paramNum++;
      out += `$${paramNum}`;
      continue;
    }
    out += ch;
  }

  // Normalize literal boolean comparisons outside quotes
  out = out
    .replace(/\b(is_active|is_setup_complete|is_default)\s*=\s*1\b/gi, '$1 = TRUE')
    .replace(/\b(is_active|is_setup_complete|is_default)\s*=\s*0\b/gi, '$1 = FALSE')
    .replace(/\bLIKE\b/g, 'ILIKE');

  if (options.autoReturningId && /^\s*INSERT\s+INTO\b/i.test(out) && !/\bRETURNING\b/i.test(out)) {
    // Only auto-append RETURNING id when target table has an id column (skip composite-PK join tables like user_projects)
    if (!/^\s*INSERT\s+INTO\s+(?:public\.)?user_projects\b/i.test(out)) {
      out = out.replace(/;\s*$/, '') + ' RETURNING id';
    }
  }

  const safeParams = Array.isArray(params)
    ? params.map((p, idx) => {
        if (p === undefined) return null;
        if (boolIndices.has(idx)) return coerceBoolean(p);
        return p;
      })
    : [];

  return { text: out, values: safeParams };
}

async function seedDefaultProjectIfNeeded(activePool) {
  try {
    await activePool.query(
      `INSERT INTO public.projects (id, code, name, description, is_active, is_default)
       VALUES (1, 'MAIN', 'คลังกลาง', 'คลังสินค้ากลาง (โครงการเริ่มต้น)', TRUE, TRUE)
       ON CONFLICT (code) DO NOTHING`
    );
    await activePool.query(
      `SELECT setval(
         pg_get_serial_sequence('public.projects', 'id'),
         COALESCE((SELECT MAX(id) FROM public.projects), 1),
         (SELECT COUNT(*) > 0 FROM public.projects)
       )`
    );
  } catch (err) {
    console.warn('⚠️ Postgres default project check skipped:', err.message);
  }
}

async function seedDefaultAdminIfNeeded(activePool) {
  try {
    const res = await activePool.query('SELECT COUNT(*) as count FROM users');
    const count = res.rows[0] ? Number(res.rows[0].count) : 0;
    if (count === 0) {
      const bcrypt = require('bcryptjs');
      const hash = bcrypt.hashSync('123456', 10);
      await activePool.query(
        'INSERT INTO users (username, password_hash, name, role, security_question, security_answer, is_setup_complete) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        ['admin', hash, 'Admin / ผู้ดูแลระบบ', 'admin', 'รหัสพนักงานของคุณคืออะไร', 'admin', true]
      );
    }
  } catch (err) {
    console.warn('⚠️ Postgres default admin check skipped:', err.message);
  }
}

async function getDb(databaseUrl) {
  const targetUrl = String(databaseUrl || activeUrl || '').trim();
  if (!targetUrl) {
    throw new Error('ยังไม่ได้ตั้งค่า DATABASE_URL สำหรับฐานข้อมูลออนไลน์ (Supabase)');
  }

  if (pool && activeUrl === targetUrl && connected) {
    return pool;
  }

  if (pool && activeUrl !== targetUrl) {
    await closeDb();
  }

  const maxPoolSize = parseInt(process.env.DB_POOL_MAX, 10) || (isCloudHosted() ? 6 : 3);

  const nextPool = new Pool({
    connectionString: targetUrl,
    max: maxPoolSize,
    idleTimeoutMillis: 20000,
    connectionTimeoutMillis: 10000,
    ssl: buildSslOption(targetUrl)
  });

  nextPool.on('error', (err) => {
    console.error('❌ Unexpected PostgreSQL idle client error:', err.message);
  });

  try {
    await nextPool.query('SELECT 1 as ok');
    pool = nextPool;
    activeUrl = targetUrl;
    connected = true;
    await seedDefaultProjectIfNeeded(pool);
    await seedDefaultAdminIfNeeded(pool);
    return pool;
  } catch (err) {
    connected = false;
    try { await nextPool.end(); } catch (_) {}
    throw err;
  }
}

async function closeDb() {
  if (pool) {
    const closing = pool;
    pool = null;
    activeUrl = '';
    connected = false;
    try {
      await closing.end();
    } catch (err) {
      console.error('Error closing PostgreSQL pool:', err.message);
    }
  }
}

async function queryAll(sql, params = []) {
  if (!pool) throw new Error('PostgreSQL pool is not initialized');
  const { text, values } = translateSqlAndParams(sql, params);
  const res = await pool.query(text, values);
  return res.rows;
}

async function queryOne(sql, params = []) {
  const rows = await queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

async function runSql(sql, params = []) {
  if (!pool) throw new Error('PostgreSQL pool is not initialized');
  const { text, values } = translateSqlAndParams(sql, params, { autoReturningId: true });
  const res = await pool.query(text, values);
  const changes = typeof res.rowCount === 'number' ? res.rowCount : 0;
  const lastId = res.rows && res.rows[0] && res.rows[0].id !== undefined ? Number(res.rows[0].id) : 0;
  return { changes, lastId };
}

async function runTransaction(fn) {
  if (!pool) throw new Error('PostgreSQL pool is not initialized');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const txQueryAll = async (sql, params = []) => {
      const { text, values } = translateSqlAndParams(sql, params);
      const res = await client.query(text, values);
      return res.rows;
    };

    const txQueryOne = async (sql, params = []) => {
      const rows = await txQueryAll(sql, params);
      return rows.length > 0 ? rows[0] : null;
    };

    const txRunSql = async (sql, params = []) => {
      const { text, values } = translateSqlAndParams(sql, params, { autoReturningId: true });
      const res = await client.query(text, values);
      const changes = typeof res.rowCount === 'number' ? res.rowCount : 0;
      const lastId = res.rows && res.rows[0] && res.rows[0].id !== undefined ? Number(res.rows[0].id) : 0;
      return { changes, lastId };
    };

    const txExec = async (sql, params = []) => {
      const { text, values } = translateSqlAndParams(sql, params);
      const res = await client.query(text, values);
      return typeof res.rowCount === 'number' ? res.rowCount : 0;
    };

    const result = await fn({
      exec: txExec,
      runSql: txRunSql,
      queryAll: txQueryAll,
      queryOne: txQueryOne
    });

    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function testConnection(databaseUrl) {
  const targetUrl = String(databaseUrl || '').trim();
  const host = extractDbHost(targetUrl);
  const start = Date.now();

  if (!targetUrl) {
    return {
      ok: false,
      latencyMs: 0,
      host: '',
      error: 'กรุณาระบุ Connection String (DATABASE_URL)'
    };
  }

  const testPool = new Pool({
    connectionString: targetUrl,
    max: 1,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 5000,
    ssl: buildSslOption(targetUrl)
  });

  try {
    const res = await testPool.query('SELECT 1 as ok, NOW() as server_time');
    return {
      ok: true,
      latencyMs: Date.now() - start,
      host,
      serverTime: res.rows[0] ? res.rows[0].server_time : null
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      host,
      error: err.message
    };
  } finally {
    try { await testPool.end(); } catch (_) {}
  }
}

function isConnected() {
  return connected && Boolean(pool);
}

function getHost() {
  return extractDbHost(activeUrl);
}

module.exports = {
  getDb,
  closeDb,
  queryAll,
  queryOne,
  runSql,
  runTransaction,
  testConnection,
  isConnected,
  getHost,
  translateSqlAndParams
};
