/**
 * Prepare clean seed database & referenced product images for the production installer.
 * - Reads current database/stock.db (WITHOUT modifying it)
 * - Ensures Multi-Project schema (projects MAIN/'คลังกลาง', shared_product_images, user_projects)
 * - Keeps all products (project_id = 1) and admin account
 * - Clears withdrawals, stock_in, activity_logs, technicians, user_projects, and non-admin users
 * - Copies only referenced product images into build/seed/uploads/products/
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');

const ROOT = path.join(__dirname, '..');
const SOURCE_DB = path.join(ROOT, 'database', 'stock.db');
const SOURCE_UPLOADS = path.join(ROOT, 'public', 'uploads', 'products');
const SEED_DIR = path.join(ROOT, 'build', 'seed');
const TARGET_DB = path.join(SEED_DIR, 'stock.db');
const TARGET_UPLOADS = path.join(SEED_DIR, 'uploads', 'products');

function normalizeMatchKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function queryAllSync(db, sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length > 0) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryOneSync(db, sql, params = []) {
  const rows = queryAllSync(db, sql, params);
  return rows.length > 0 ? rows[0] : null;
}

async function main() {
  if (!fs.existsSync(SOURCE_DB)) {
    throw new Error(`Source database not found: ${SOURCE_DB}`);
  }

  // Clean previous seed directory
  if (fs.existsSync(SEED_DIR)) {
    fs.rmSync(SEED_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TARGET_UPLOADS, { recursive: true });

  const wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
  const SQL = await initSqlJs({ wasmBinary });
  const db = new SQL.Database(fs.readFileSync(SOURCE_DB));

  // Ensure multi-project tables exist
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
  `);

  // Ensure default project MAIN (id=1) exists & clean extra test projects
  db.run('DELETE FROM projects WHERE id != 1;');
  db.run(
    `INSERT OR REPLACE INTO projects (id, code, name, description, is_active, is_default)
     VALUES (1, 'MAIN', 'คลังกลาง', 'คลังสินค้ากลาง (โครงการเริ่มต้น)', 1, 1)`
  );

  // Ensure project_id exists on products (for legacy source DB)
  const prodCols = queryAllSync(db, 'PRAGMA table_info(products)');
  if (!prodCols.some((c) => c.name === 'project_id')) {
    db.run('ALTER TABLE products ADD COLUMN project_id INTEGER NOT NULL DEFAULT 1;');
  }
  db.run('UPDATE products SET project_id = 1;');

  // 1. Clean transactional & test tables
  db.run('DELETE FROM withdrawals;');
  db.run('DELETE FROM stock_in;');
  db.run('DELETE FROM activity_logs;');
  db.run('DELETE FROM user_projects;');
  db.run('DELETE FROM technicians;');
  db.run("DELETE FROM users WHERE username != 'admin';");

  // Ensure admin user exists
  const adminRow = queryOneSync(db, "SELECT COUNT(*) as c FROM users WHERE username = 'admin'");
  const adminCount = adminRow ? Number(adminRow.c) : 0;

  if (adminCount === 0) {
    const hash = bcrypt.hashSync('123456', 10);
    db.run(
      'INSERT INTO users (username, password_hash, name, role, security_question, security_answer, is_setup_complete) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ['admin', hash, 'Admin / ผู้ดูแลระบบ', 'admin', 'รหัสพนักงานของคุณคืออะไร', 'admin', 1]
    );
  }

  // 2. Populate shared_product_images & gather referenced files
  db.run('DELETE FROM shared_product_images;');
  const prodWithImages = queryAllSync(
    db,
    "SELECT code, name, image_url FROM products WHERE image_url IS NOT NULL AND TRIM(image_url) != ''"
  );
  const referencedFiles = new Set();
  for (const p of prodWithImages) {
    const filename = path.basename(String(p.image_url).trim());
    if (!filename) continue;
    referencedFiles.add(filename);

    let contentHash = null;
    let fileSize = 0;
    const srcPath = path.join(SOURCE_UPLOADS, filename);
    if (fs.existsSync(srcPath)) {
      const buf = fs.readFileSync(srcPath);
      contentHash = crypto.createHash('sha256').update(buf).digest('hex');
      fileSize = buf.length;
    }

    db.run(
      `INSERT OR IGNORE INTO shared_product_images (filename, image_url, content_hash, match_code, match_name, file_size)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [filename, String(p.image_url).trim(), contentHash, normalizeMatchKey(p.code) || null, normalizeMatchKey(p.name) || null, fileSize]
    );
  }

  // Reset autoincrement counters for cleared tables
  try {
    db.run("DELETE FROM sqlite_sequence WHERE name IN ('withdrawals', 'stock_in', 'activity_logs', 'technicians');");
  } catch (_) {}

  // Compact database
  db.run('VACUUM;');

  // Verify final counts
  const counts = {};
  for (const t of ['projects', 'products', 'shared_product_images', 'users', 'user_projects', 'technicians', 'withdrawals', 'stock_in', 'activity_logs']) {
    const row = queryOneSync(db, `SELECT COUNT(*) as c FROM ${t}`);
    counts[t] = row ? Number(row.c) : 0;
  }

  // Save clean seed DB
  const exported = Buffer.from(db.export());
  fs.writeFileSync(TARGET_DB, exported);
  db.close();

  // Copy referenced product images
  let copied = 0;
  let missing = 0;
  let totalBytes = 0;
  for (const filename of referencedFiles) {
    const src = path.join(SOURCE_UPLOADS, filename);
    const dst = path.join(TARGET_UPLOADS, filename);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
      totalBytes += fs.statSync(dst).size;
      copied++;
    } else {
      missing++;
    }
  }

  console.log('✅ Clean seed data prepared successfully:');
  console.log('   Database:', TARGET_DB, `(${(exported.length / 1024).toFixed(1)} KB)`);
  console.log('   Table counts:', counts);
  console.log(`   Product images copied: ${copied} (${(totalBytes / (1024 * 1024)).toFixed(1)} MB), missing: ${missing}`);
}

main().catch((err) => {
  console.error('❌ Failed to prepare seed data:', err);
  process.exit(1);
});
