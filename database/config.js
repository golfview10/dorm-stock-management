const fs = require('fs');
const path = require('path');

const DEFAULT_SUPABASE_URL = 'https://vecnpycihwetjetmkaab.supabase.co';
const DEFAULT_STORAGE_BUCKET = 'product-images';

function isCloudHosted() {
  const flag = String(process.env.CLOUD_HOST || process.env.RENDER || '').trim().toLowerCase();
  return (
    ['1', 'true', 'yes'].includes(flag) ||
    Boolean(process.env.KOYEB_APP_NAME || process.env.FLY_APP_NAME || process.env.RAILWAY_ENVIRONMENT)
  );
}

function getConfigPath() {
  if (process.env.STOCK_DATA_DIR) {
    return path.join(process.env.STOCK_DATA_DIR, 'db-config.json');
  }
  return path.join(__dirname, 'db-config.json');
}

function readRawFileConfig() {
  const cfgPath = getConfigPath();
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    console.warn('⚠️ Failed to read db-config.json:', err.message);
    return {};
  }
}

function normalizeMode(mode) {
  const m = String(mode || '').trim().toLowerCase();
  return m === 'online' ? 'online' : 'local';
}

function extractDbHost(databaseUrl) {
  if (!databaseUrl) return '';
  try {
    const u = new URL(databaseUrl);
    return u.hostname || '';
  } catch (_) {
    return '';
  }
}

function maskDatabaseUrl(databaseUrl) {
  if (!databaseUrl) return '';
  try {
    const u = new URL(databaseUrl);
    if (u.password) {
      u.password = '****';
    }
    return u.toString();
  } catch (_) {
    return '****';
  }
}

function maskSecretKey(secretKey) {
  if (!secretKey) return '';
  const str = String(secretKey).trim();
  if (str.length <= 8) return '****';
  return `${str.slice(0, 6)}...${str.slice(-4)}`;
}

function isMaskedValue(val) {
  if (!val) return false;
  const s = String(val).trim();
  return s.includes('****') || /^\S{6}\.\.\.\S{4}$/.test(s);
}

function sanitizeEnvCredential(val) {
  if (!val) return '';
  let s = String(val).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/^Bearer\s+/i, '').replace(/[\r\n\t ]+/g, '');
  return s;
}

function sanitizeEnvUrl(val) {
  if (!val) return '';
  let s = String(val).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/[\r\n\t]+/g, '').trim();
}

/**
 * Loads effective database & storage configuration.
 * Priority: Cloud Host lock ('online') > Environment variables (.env) > db-config.json > defaults.
 */
function loadDbConfig() {
  const fileCfg = readRawFileConfig();
  const cloudHosted = isCloudHosted();

  const envMode = process.env.DB_MODE ? process.env.DB_MODE.trim() : '';
  const envDatabaseUrl = sanitizeEnvUrl(process.env.DATABASE_URL);
  const envSupabaseUrl = sanitizeEnvUrl(process.env.SUPABASE_URL);
  const envServiceKey = sanitizeEnvCredential(process.env.SUPABASE_SERVICE_KEY);
  const envBucket = sanitizeEnvUrl(process.env.SUPABASE_STORAGE_BUCKET);
  const envRemoteAppUrl = sanitizeEnvUrl(process.env.REMOTE_APP_URL);

  const databaseUrl = envDatabaseUrl || sanitizeEnvUrl(fileCfg.databaseUrl);
  const mode = cloudHosted
    ? 'online'
    : normalizeMode(envMode || fileCfg.mode || (databaseUrl ? 'online' : 'local'));
  const supabaseUrl = (envSupabaseUrl || sanitizeEnvUrl(fileCfg.supabaseUrl) || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const supabaseServiceKey = envServiceKey || sanitizeEnvCredential(fileCfg.supabaseServiceKey);
  const storageBucket = envBucket || sanitizeEnvUrl(fileCfg.storageBucket) || DEFAULT_STORAGE_BUCKET;
  const remoteAppUrl = (envRemoteAppUrl || sanitizeEnvUrl(fileCfg.remoteAppUrl)).replace(/\/+$/, '');

  return {
    mode,
    databaseUrl,
    supabaseUrl,
    supabaseServiceKey,
    storageBucket,
    remoteAppUrl,
    isCloudHosted: cloudHosted,
    configPath: getConfigPath(),
    envOverride: Boolean(cloudHosted || envMode || envDatabaseUrl),
    envOverrides: {
      mode: Boolean(cloudHosted || envMode),
      databaseUrl: Boolean(envDatabaseUrl),
      supabaseUrl: Boolean(envSupabaseUrl),
      supabaseServiceKey: Boolean(envServiceKey),
      storageBucket: Boolean(envBucket),
      remoteAppUrl: Boolean(envRemoteAppUrl)
    }
  };
}

/**
 * Saves database configuration to db-config.json (merges with existing saved values).
 * Empty or masked secret fields preserve the previously saved secret unless explicitly cleared.
 */
function saveDbConfig(cfg = {}) {
  const existing = readRawFileConfig();
  const next = { ...existing };

  if (cfg.mode !== undefined) {
    next.mode = normalizeMode(cfg.mode);
  } else if (!next.mode) {
    next.mode = 'local';
  }

  if (cfg.clearDatabaseUrl) {
    next.databaseUrl = '';
  } else if (cfg.databaseUrl !== undefined) {
    const val = String(cfg.databaseUrl || '').trim();
    if (val && !isMaskedValue(val)) {
      next.databaseUrl = val;
    }
  }

  if (cfg.supabaseUrl !== undefined) {
    const val = String(cfg.supabaseUrl || '').trim().replace(/\/+$/, '');
    next.supabaseUrl = val || DEFAULT_SUPABASE_URL;
  } else if (!next.supabaseUrl) {
    next.supabaseUrl = DEFAULT_SUPABASE_URL;
  }

  if (cfg.clearSupabaseServiceKey) {
    next.supabaseServiceKey = '';
  } else if (cfg.supabaseServiceKey !== undefined) {
    const val = String(cfg.supabaseServiceKey || '').trim();
    if (val && !isMaskedValue(val)) {
      next.supabaseServiceKey = val;
    }
  }

  if (cfg.storageBucket !== undefined) {
    const val = String(cfg.storageBucket || '').trim();
    next.storageBucket = val || DEFAULT_STORAGE_BUCKET;
  } else if (!next.storageBucket) {
    next.storageBucket = DEFAULT_STORAGE_BUCKET;
  }

  if (cfg.remoteAppUrl !== undefined) {
    next.remoteAppUrl = String(cfg.remoteAppUrl || '').trim().replace(/\/+$/, '');
  }

  const cfgPath = getConfigPath();
  const cfgDir = path.dirname(cfgPath);
  if (!fs.existsSync(cfgDir)) {
    fs.mkdirSync(cfgDir, { recursive: true });
  }

  const payload = JSON.stringify(next, null, 2);
  const tmpPath = cfgPath + '.tmp';
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, cfgPath);
  } catch (_) {
    fs.writeFileSync(cfgPath, payload, 'utf8');
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (__) {}
  }

  return loadDbConfig();
}

/**
 * Returns a UI-safe copy of the database config with credentials masked.
 */
function getSafeDbConfig() {
  const cfg = loadDbConfig();
  return {
    mode: cfg.mode,
    databaseUrlMasked: maskDatabaseUrl(cfg.databaseUrl),
    hasDatabaseUrl: Boolean(cfg.databaseUrl),
    host: extractDbHost(cfg.databaseUrl),
    supabaseUrl: cfg.supabaseUrl,
    hasSupabaseServiceKey: Boolean(cfg.supabaseServiceKey),
    supabaseServiceKeyMasked: maskSecretKey(cfg.supabaseServiceKey),
    storageBucket: cfg.storageBucket,
    remoteAppUrl: cfg.remoteAppUrl,
    isCloudHosted: cfg.isCloudHosted,
    configPath: cfg.configPath,
    envOverride: cfg.envOverride,
    envOverrides: cfg.envOverrides
  };
}

module.exports = {
  loadDbConfig,
  saveDbConfig,
  getConfigPath,
  getSafeDbConfig,
  isCloudHosted,
  maskDatabaseUrl,
  extractDbHost,
  isMaskedValue,
  DEFAULT_SUPABASE_URL,
  DEFAULT_STORAGE_BUCKET
};
