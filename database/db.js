const { loadDbConfig, extractDbHost, isMaskedValue } = require('./config');
const localSqlite = require('./adapters/local-sqlite');
const onlinePostgres = require('./adapters/online-postgres');

let activeMode = null; // 'online' | 'local'
let activeAdapter = null;
let lastError = null;

function getDbPath() {
  return localSqlite.getDbPath();
}

function getDbMode() {
  if (activeMode) return activeMode;
  return loadDbConfig().mode;
}

function getDbStatus() {
  const cfg = loadDbConfig();
  const mode = activeMode || cfg.mode;
  const isOnline = mode === 'online';
  const connected = isOnline ? onlinePostgres.isConnected() : localSqlite.isConnected();
  const host = isOnline ? (onlinePostgres.getHost() || extractDbHost(cfg.databaseUrl)) : 'localhost';
  const storageEnabled = isOnline && Boolean(cfg.supabaseUrl && cfg.supabaseServiceKey);

  return {
    mode,
    provider: isOnline ? 'supabase-postgres' : 'local-sqlite',
    connected,
    host,
    storageEnabled,
    isCloudHosted: Boolean(cfg.isCloudHosted),
    dbPath: isOnline ? null : getDbPath(),
    lastError: lastError ? lastError.message : null
  };
}

/**
 * Returns SQL expression that extracts Thailand (Asia/Bangkok, UTC+7) DATE from a timestamp column.
 */
function dateExpr(col) {
  if (getDbMode() === 'online') {
    return `(${col} AT TIME ZONE 'Asia/Bangkok')::date`;
  }
  return `DATE(${col}, '+7 hours')`;
}

/**
 * Returns SQL expression for today's date in Thailand (Asia/Bangkok, UTC+7).
 */
function todayDateExpr() {
  if (getDbMode() === 'online') {
    return `(NOW() AT TIME ZONE 'Asia/Bangkok')::date`;
  }
  return `DATE('now', '+7 hours')`;
}

async function getDb() {
  if (activeAdapter && activeMode) {
    if (activeMode === 'online' && onlinePostgres.isConnected()) {
      return onlinePostgres.getDb();
    }
    if (activeMode === 'local' && localSqlite.isConnected()) {
      return localSqlite.getDb();
    }
  }

  const cfg = loadDbConfig();
  lastError = null;

  if (cfg.mode === 'online') {
    try {
      const pool = await onlinePostgres.getDb(cfg.databaseUrl);
      activeMode = 'online';
      activeAdapter = onlinePostgres;
      return pool;
    } catch (err) {
      lastError = err;
      throw err;
    }
  }

  const sqliteDb = await localSqlite.getDb();
  activeMode = 'local';
  activeAdapter = localSqlite;
  return sqliteDb;
}

function saveDb() {
  if (activeMode === 'local') {
    localSqlite.saveDb();
  }
}

async function closeDb() {
  if (activeAdapter) {
    await activeAdapter.closeDb();
  } else {
    await localSqlite.closeDb();
    await onlinePostgres.closeDb();
  }
  activeAdapter = null;
  activeMode = null;
}

/**
 * Closes the active database connection, reloads config from disk/ENV,
 * and initializes the newly selected adapter live without restarting the app.
 */
async function reloadDb() {
  await closeDb();
  await getDb();
  return getDbStatus();
}

/**
 * Tests candidate online Supabase Postgres + optional Supabase Storage config without saving.
 * Empty or masked fields automatically fall back to currently saved config.
 */
async function testOnlineConfig(cfg = {}) {
  const saved = loadDbConfig();

  const rawUrl = cfg.databaseUrl !== undefined ? String(cfg.databaseUrl || '').trim() : '';
  const databaseUrl = rawUrl && !isMaskedValue(rawUrl) ? rawUrl : saved.databaseUrl;

  const supabaseUrl = (String(cfg.supabaseUrl || '').trim() || saved.supabaseUrl).replace(/\/+$/, '');

  const rawKey = cfg.supabaseServiceKey !== undefined ? String(cfg.supabaseServiceKey || '').trim() : '';
  const supabaseServiceKey = rawKey && !isMaskedValue(rawKey) ? rawKey : saved.supabaseServiceKey;

  const storageBucket = String(cfg.storageBucket || '').trim() || saved.storageBucket || 'product-images';

  const dbRes = await onlinePostgres.testConnection(databaseUrl);

  let storageOk = null;
  let storageError = null;

  if (supabaseUrl && supabaseServiceKey) {
    try {
      const { createClient } = require('@supabase/supabase-js');
      const options = {
        auth: { persistSession: false, autoRefreshToken: false }
      };
      if (typeof globalThis.WebSocket === 'undefined') {
        options.realtime = {
          transport: class NoopWebSocket {
            constructor() {}
            close() {}
            send() {}
          }
        };
      }
      const client = createClient(supabaseUrl, supabaseServiceKey, options);
      const { error } = await client.storage.from(storageBucket).list('', { limit: 1 });
      if (error) {
        storageOk = false;
        storageError = error.message;
      } else {
        storageOk = true;
      }
    } catch (err) {
      storageOk = false;
      storageError = err.message;
    }
  } else {
    storageOk = false;
    storageError = 'ยังไม่ได้ระบุ Supabase Secret Key (จำเป็นสำหรับการอัปโหลดรูปขึ้น Storage)';
  }

  return {
    ok: dbRes.ok,
    dbOk: dbRes.ok,
    storageOk,
    latencyMs: dbRes.latencyMs,
    host: dbRes.host,
    error: dbRes.ok ? null : dbRes.error,
    storageError
  };
}

async function queryAll(sql, params = []) {
  await getDb();
  return activeAdapter.queryAll(sql, params);
}

async function queryOne(sql, params = []) {
  await getDb();
  return activeAdapter.queryOne(sql, params);
}

async function runSql(sql, params = []) {
  await getDb();
  return activeAdapter.runSql(sql, params);
}

async function runTransaction(fn) {
  await getDb();
  return activeAdapter.runTransaction(fn);
}

async function logActivity({ userId, username, projectId, action, actionType, description, details, ip }) {
  try {
    const detailsStr = typeof details === 'object' && details !== null ? JSON.stringify(details) : (details || null);
    await runSql(
      `INSERT INTO activity_logs (user_id, username, project_id, action, action_type, description, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId || null, username || 'ระบบ', projectId || null, action, actionType || 'ทั่วไป', description, detailsStr, ip || null]
    );
  } catch (err) {
    console.error('Failed to log activity:', err.message || err);
  }
}

module.exports = {
  getDb,
  getDbPath,
  getDbMode,
  getDbStatus,
  dateExpr,
  todayDateExpr,
  saveDb,
  closeDb,
  reloadDb,
  testOnlineConfig,
  queryAll,
  queryOne,
  runSql,
  runTransaction,
  logActivity
};
