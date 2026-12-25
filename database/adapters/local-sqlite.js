const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');

function getDbPath() {
  if (process.env.STOCK_DATA_DIR) {
    return path.join(process.env.STOCK_DATA_DIR, 'database', 'stock.db');
  }
  return path.join(__dirname, '..', 'stock.db');
}

const SCHEMA_PATH = path.join(__dirname, '..', 'schema.sql');

let db = null;
let SQL = null;
let txChain = Promise.resolve();

function cleanParams(params) {
  if (!Array.isArray(params)) return [];
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    return p;
  });
}

function normalizeMatchKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function queryAllSync(sql, params = []) {
  const safeParams = cleanParams(params);
  const stmt = db.prepare(sql);
  if (safeParams.length > 0) stmt.bind(safeParams);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

function queryOneSync(sql, params = []) {
  const results = queryAllSync(sql, params);
  return results.length > 0 ? results[0] : null;
}

function saveDb() {
  if (!db) return;
  const dbPath = getDbPath();
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
  const data = db.export();
  const buffer = Buffer.from(data);
  const tmpPath = dbPath + '.tmp';
  try {
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, dbPath);
  } catch (_) {
    fs.writeFileSync(dbPath, buffer);
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (__) {}
  }
}

function tableExists(tableName) {
  const row = queryOneSync(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName]
  );
  return Boolean(row);
}

function getTableSql(tableName) {
  const row = queryOneSync(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tableName]
  );
  return row ? String(row.sql || '') : '';
}

function runLegacyMigrations() {
  let mutated = false;

  // Ensure new multi-project & shared-image tables exist
  db.run(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      is_active BOOLEAN DEFAULT 1,
      is_default BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_projects (
      user_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, project_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS shared_product_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT UNIQUE NOT NULL,
      image_url TEXT NOT NULL,
      content_hash TEXT,
      match_code TEXT,
      match_name TEXT,
      file_size INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      user_id INTEGER,
      username TEXT,
      action TEXT NOT NULL,
      action_type TEXT NOT NULL,
      description TEXT NOT NULL,
      details TEXT,
      ip_address TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS housekeeping_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      initial_balance INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (project_id, code),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS housekeeping_daily_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      log_date TEXT NOT NULL,
      qty_in INTEGER NOT NULL DEFAULT 0,
      qty_out INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (item_id, log_date),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES housekeeping_items(id) ON DELETE CASCADE,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
    );
  `);

  // Seed default project MAIN (id=1)
  const defaultProj = queryOneSync('SELECT id FROM projects WHERE id = 1 OR code = ?', ['MAIN']);
  if (!defaultProj) {
    db.run(
      `INSERT OR IGNORE INTO projects (id, code, name, description, is_active, is_default)
       VALUES (1, 'MAIN', 'คลังกลาง', 'คลังสินค้ากลาง (โครงการเริ่มต้น)', 1, 1)`
    );
    mutated = true;
  }

  // Legacy column migrations on technicians
  try {
    const techCols = queryAllSync('PRAGMA table_info(technicians)');
    if (!techCols.some((c) => c.name === 'emp_code')) {
      db.run('ALTER TABLE technicians ADD COLUMN emp_code TEXT');
      mutated = true;
    }
    if (!techCols.some((c) => c.name === 'project_id')) {
      db.run('ALTER TABLE technicians ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1');
      db.run('UPDATE technicians SET project_id = 1 WHERE project_id IS NULL');
      mutated = true;
    }
  } catch (e) {
    console.error('Migration error (technicians):', e);
  }

  // Legacy column migrations on withdrawals & stock_in & activity_logs
  try {
    const wCols = queryAllSync('PRAGMA table_info(withdrawals)');
    if (!wCols.some((c) => c.name === 'user_id')) {
      db.run('ALTER TABLE withdrawals ADD COLUMN user_id INTEGER');
      mutated = true;
    }
    if (!wCols.some((c) => c.name === 'returned_quantity')) {
      db.run('ALTER TABLE withdrawals ADD COLUMN returned_quantity INTEGER DEFAULT 0');
      mutated = true;
    }
    if (!wCols.some((c) => c.name === 'project_id')) {
      db.run('ALTER TABLE withdrawals ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1');
      db.run('UPDATE withdrawals SET project_id = 1 WHERE project_id IS NULL');
      mutated = true;
    }

    const sCols = queryAllSync('PRAGMA table_info(stock_in)');
    if (!sCols.some((c) => c.name === 'user_id')) {
      db.run('ALTER TABLE stock_in ADD COLUMN user_id INTEGER');
      mutated = true;
    }
    if (!sCols.some((c) => c.name === 'withdrawal_id')) {
      db.run('ALTER TABLE stock_in ADD COLUMN withdrawal_id INTEGER');
      mutated = true;
    }
    if (!sCols.some((c) => c.name === 'project_id')) {
      db.run('ALTER TABLE stock_in ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1');
      db.run('UPDATE stock_in SET project_id = 1 WHERE project_id IS NULL');
      mutated = true;
    }

    const aCols = queryAllSync('PRAGMA table_info(activity_logs)');
    if (!aCols.some((c) => c.name === 'project_id')) {
      db.run('ALTER TABLE activity_logs ADD COLUMN project_id INTEGER');
      db.run('UPDATE activity_logs SET project_id = 1 WHERE project_id IS NULL');
      mutated = true;
    }
  } catch (e) {
    console.error('Migration error (withdrawals/stock_in/activity_logs):', e);
  }

  // Safe table rebuild for users if technician_id missing or CHECK lacks 'technician'
  try {
    const uCols = queryAllSync('PRAGMA table_info(users)');
    if (!uCols.some((c) => c.name === 'security_question')) {
      db.run('ALTER TABLE users ADD COLUMN security_question TEXT');
      db.run('ALTER TABLE users ADD COLUMN security_answer TEXT');
      mutated = true;
    }
    if (!uCols.some((c) => c.name === 'is_setup_complete')) {
      db.run('ALTER TABLE users ADD COLUMN is_setup_complete BOOLEAN DEFAULT 0');
      db.run('UPDATE users SET is_setup_complete = 1');
      mutated = true;
    }

    const refreshedUCols = queryAllSync('PRAGMA table_info(users)');
    const hasTechId = refreshedUCols.some((c) => c.name === 'technician_id');
    const userTableSql = getTableSql('users');
    const needsUserRebuild =
      !hasTechId ||
      (/CHECK\s*\(/i.test(userTableSql) && (!/'technician'/i.test(userTableSql) || !/'housekeeper'/i.test(userTableSql)));

    if (needsUserRebuild) {
      db.run('PRAGMA foreign_keys = OFF');
      db.run('BEGIN TRANSACTION');
      try {
        db.run(`
          CREATE TABLE users_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            name TEXT NOT NULL,
            role TEXT DEFAULT 'staff' CHECK (role IN ('admin', 'staff', 'technician', 'housekeeper')),
            technician_id INTEGER UNIQUE,
            security_question TEXT,
            security_answer TEXT,
            is_active BOOLEAN DEFAULT 1,
            is_setup_complete BOOLEAN DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (technician_id) REFERENCES technicians(id) ON DELETE SET NULL
          )
        `);
        const techIdExpr = hasTechId ? 'technician_id' : 'NULL';
        db.run(`
          INSERT INTO users_new (id, username, password_hash, name, role, technician_id, security_question, security_answer, is_active, is_setup_complete, created_at)
          SELECT id, username, password_hash, name, role, ${techIdExpr}, security_question, security_answer, is_active, is_setup_complete, created_at
          FROM users
        `);
        db.run('DROP TABLE users');
        db.run('ALTER TABLE users_new RENAME TO users');
        db.run('COMMIT');
        mutated = true;
      } catch (err) {
        try { db.run('ROLLBACK'); } catch (_) {}
        throw err;
      } finally {
        db.run('PRAGMA foreign_keys = ON');
      }
    }
  } catch (e) {
    console.error('Migration error (users rebuild):', e);
  }

  // Safe table rebuild for products if project_id missing OR global UNIQUE on code still exists
  try {
    const pCols = queryAllSync('PRAGMA table_info(products)');
    if (!pCols.some((c) => c.name === 'image_url')) {
      db.run('ALTER TABLE products ADD COLUMN image_url TEXT');
      mutated = true;
    }
    if (!pCols.some((c) => c.name === 'barcode')) {
      db.run('ALTER TABLE products ADD COLUMN barcode TEXT');
      mutated = true;
    }

    const refreshedPCols = queryAllSync('PRAGMA table_info(products)');
    const hasProjectId = refreshedPCols.some((c) => c.name === 'project_id');
    const prodSql = getTableSql('products');
    const hasGlobalCodeUnique = /\bcode\s+TEXT\s+UNIQUE\b/i.test(prodSql);

    if (!hasProjectId || hasGlobalCodeUnique) {
      db.run('PRAGMA foreign_keys = OFF');
      db.run('BEGIN TRANSACTION');
      try {
        db.run(`
          CREATE TABLE products_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL DEFAULT 1,
            code TEXT NOT NULL,
            barcode TEXT,
            name TEXT NOT NULL,
            quantity INTEGER DEFAULT 0,
            unit TEXT,
            category TEXT,
            min_stock INTEGER DEFAULT 0,
            image_url TEXT,
            is_active BOOLEAN DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (project_id, code),
            FOREIGN KEY (project_id) REFERENCES projects(id)
          )
        `);
        const projectIdExpr = hasProjectId ? 'COALESCE(project_id, 1)' : '1';
        db.run(`
          INSERT INTO products_new (id, project_id, code, barcode, name, quantity, unit, category, min_stock, image_url, is_active, created_at, updated_at)
          SELECT id, ${projectIdExpr}, code, barcode, name, quantity, unit, category, min_stock, image_url, is_active, created_at, updated_at
          FROM products
        `);
        db.run('DROP TABLE products');
        db.run('ALTER TABLE products_new RENAME TO products');
        db.run('COMMIT');
        mutated = true;
      } catch (err) {
        try { db.run('ROLLBACK'); } catch (_) {}
        throw err;
      } finally {
        db.run('PRAGMA foreign_keys = ON');
      }
    }
  } catch (e) {
    console.error('Migration error (products rebuild):', e);
  }

  // Ensure all multi-project & shared-image indexes exist
  try {
    db.run(`
      CREATE INDEX IF NOT EXISTS idx_products_code ON products(code);
      CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
      CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_products_project_barcode ON products(project_id, barcode) WHERE barcode IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_products_project_category ON products(project_id, category);
      CREATE INDEX IF NOT EXISTS idx_products_project_active ON products(project_id, is_active, quantity);
      CREATE INDEX IF NOT EXISTS idx_technicians_project ON technicians(project_id);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_product ON withdrawals(product_id);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_technician ON withdrawals(technician_id);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_date ON withdrawals(created_at);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_project_created ON withdrawals(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_tech_created ON withdrawals(technician_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_in_product ON stock_in(product_id);
      CREATE INDEX IF NOT EXISTS idx_stock_in_project_created ON stock_in(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_stock_in_withdrawal ON stock_in(withdrawal_id) WHERE withdrawal_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_type ON activity_logs(action_type);
      CREATE INDEX IF NOT EXISTS idx_activity_logs_project_created ON activity_logs(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_shared_images_hash ON shared_product_images(content_hash) WHERE content_hash IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_shared_images_code ON shared_product_images(match_code) WHERE match_code IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_shared_images_name ON shared_product_images(match_name) WHERE match_name IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_hk_items_project_order ON housekeeping_items(project_id, is_active, sort_order, id);
      CREATE INDEX IF NOT EXISTS idx_hk_logs_project_date ON housekeeping_daily_logs(project_id, log_date);
      CREATE INDEX IF NOT EXISTS idx_hk_logs_item_date ON housekeeping_daily_logs(item_id, log_date);
      CREATE INDEX IF NOT EXISTS idx_hk_logs_updated_by ON housekeeping_daily_logs(updated_by) WHERE updated_by IS NOT NULL;
    `);
  } catch (e) {
    console.error('Migration error (indexes):', e);
  }

  // Backfill user_projects for existing staff users without assignments
  try {
    const unassignedStaff = queryAllSync(
      `SELECT id FROM users WHERE role = 'staff' AND id NOT IN (SELECT user_id FROM user_projects)`
    );
    if (unassignedStaff.length > 0) {
      for (const s of unassignedStaff) {
        db.run('INSERT OR IGNORE INTO user_projects (user_id, project_id) VALUES (?, 1)', [s.id]);
      }
      mutated = true;
    }
  } catch (e) {
    console.error('Migration error (user_projects backfill):', e);
  }

  // Backfill shared_product_images from existing products with non-empty image_url
  try {
    const sharedCountRow = queryOneSync('SELECT COUNT(*) as c FROM shared_product_images');
    const sharedCount = sharedCountRow ? Number(sharedCountRow.c) : 0;
    if (sharedCount === 0) {
      const prodsWithImg = queryAllSync(
        "SELECT code, name, image_url FROM products WHERE image_url IS NOT NULL AND TRIM(image_url) != ''"
      );
      if (prodsWithImg.length > 0) {
        db.run('BEGIN TRANSACTION');
        try {
          for (const p of prodsWithImg) {
            const filename = path.basename(String(p.image_url).trim());
            if (!filename) continue;
            db.run(
              `INSERT OR IGNORE INTO shared_product_images (filename, image_url, match_code, match_name)
               VALUES (?, ?, ?, ?)`,
              [filename, String(p.image_url).trim(), normalizeMatchKey(p.code) || null, normalizeMatchKey(p.name) || null]
            );
          }
          db.run('COMMIT');
          mutated = true;
        } catch (err) {
          try { db.run('ROLLBACK'); } catch (_) {}
          throw err;
        }
      }
    }
  } catch (e) {
    console.error('Migration error (shared_product_images backfill):', e);
  }

  return mutated;
}

async function getDb() {
  if (db) return db;

  const wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
  SQL = await initSqlJs({ wasmBinary });

  const dbPath = getDbPath();
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // Fresh database: apply full schema.sql directly. Existing DB: run migrations safely first.
  const isFresh = !tableExists('products');
  if (isFresh) {
    const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');
    db.run(schema);
  }

  const migrated = runLegacyMigrations();

  // Seed default Admin if no users exist
  let seededAdmin = false;
  try {
    const userCountRow = queryOneSync('SELECT COUNT(*) as count FROM users');
    const userCount = userCountRow ? Number(userCountRow.count) : 0;
    if (userCount === 0) {
      const bcrypt = require('bcryptjs');
      const hash = bcrypt.hashSync('123456', 10);
      db.run(
        'INSERT INTO users (username, password_hash, name, role, security_question, security_answer, is_setup_complete) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ['admin', hash, 'Admin / ผู้ดูแลระบบ', 'admin', 'รหัสพนักงานของคุณคืออะไร', 'admin', 1]
      );
      seededAdmin = true;
    }
  } catch (e) {
    console.error('Migration error (seed admin):', e);
  }

  if (isFresh || migrated || seededAdmin) {
    saveDb();
  }

  return db;
}

async function closeDb() {
  if (db) {
    saveDb();
    db.close();
    db = null;
  }
}

async function queryAll(sql, params = []) {
  await getDb();
  return queryAllSync(sql, params);
}

async function queryOne(sql, params = []) {
  await getDb();
  return queryOneSync(sql, params);
}

async function runSql(sql, params = []) {
  await getDb();
  const safeParams = cleanParams(params);
  db.run(sql, safeParams);
  const changes = db.getRowsModified();
  const lastIdRow = queryOneSync('SELECT last_insert_rowid() as id');
  const lastId = lastIdRow ? Number(lastIdRow.id) : 0;
  saveDb();
  return { changes, lastId };
}

/**
 * Serializes async transactions on the single in-memory sql.js connection
 * so concurrent requests (e.g. parallel withdrawals) never collide.
 */
function runTransaction(fn) {
  const execute = async () => {
    await getDb();
    db.run('BEGIN TRANSACTION');
    try {
      const txExec = async (sql, params = []) => {
        db.run(sql, cleanParams(params));
        return db.getRowsModified();
      };
      const txRunSql = async (sql, params = []) => {
        db.run(sql, cleanParams(params));
        const changes = db.getRowsModified();
        const lastIdRow = queryOneSync('SELECT last_insert_rowid() as id');
        const lastId = lastIdRow ? Number(lastIdRow.id) : 0;
        return { changes, lastId };
      };
      const txQueryAll = async (sql, params = []) => queryAllSync(sql, params);
      const txQueryOne = async (sql, params = []) => queryOneSync(sql, params);

      const result = await fn({
        exec: txExec,
        runSql: txRunSql,
        queryAll: txQueryAll,
        queryOne: txQueryOne
      });
      db.run('COMMIT');
      saveDb();
      return result;
    } catch (err) {
      try { db.run('ROLLBACK'); } catch (_) {}
      throw err;
    }
  };

  const next = txChain.then(execute, execute);
  txChain = next.catch(() => {});
  return next;
}

async function testConnection() {
  const start = Date.now();
  try {
    await getDb();
    queryOneSync('SELECT 1 as ok');
    return {
      ok: true,
      latencyMs: Date.now() - start,
      host: 'localhost',
      dbPath: getDbPath()
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      host: 'localhost',
      error: err.message
    };
  }
}

function isConnected() {
  return Boolean(db);
}

module.exports = {
  getDb,
  getDbPath,
  saveDb,
  closeDb,
  queryAll,
  queryOne,
  runSql,
  runTransaction,
  testConnection,
  isConnected
};
