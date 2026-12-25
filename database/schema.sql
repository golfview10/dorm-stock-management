-- ตารางโครงการ / คลังสินค้า (Multi-Project)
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

-- ตารางช่าง/ผู้เบิก
CREATE TABLE IF NOT EXISTS technicians (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL DEFAULT 1,
  emp_code TEXT UNIQUE,
  name TEXT NOT NULL,
  department TEXT,
  is_active BOOLEAN DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id)
);

-- ตารางผู้ใช้งานระบบ (Admin / Staff / Technician)
CREATE TABLE IF NOT EXISTS users (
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
);

-- ตารางสิทธิ์การเข้าถึงโครงการของผู้ใช้ (Staff -> Projects)
CREATE TABLE IF NOT EXISTS user_projects (
  user_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  assigned_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, project_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

-- ตารางสินค้า (แยกสต็อกตาม project_id)
CREATE TABLE IF NOT EXISTS products (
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
);

-- ตารางคลังภาพสินค้ากลาง (Shared Product Images & SHA-256 Deduplication)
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

-- ตารางการเบิกสินค้า
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL DEFAULT 1,
  product_id INTEGER,
  technician_id INTEGER NOT NULL,
  user_id INTEGER,
  quantity INTEGER NOT NULL,
  returned_quantity INTEGER DEFAULT 0,
  note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  FOREIGN KEY (technician_id) REFERENCES technicians(id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- ตารางรับสินค้าเข้า (รับปกติ & คืนจากช่าง)
CREATE TABLE IF NOT EXISTS stock_in (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL DEFAULT 1,
  product_id INTEGER,
  user_id INTEGER,
  withdrawal_id INTEGER,
  quantity INTEGER NOT NULL,
  note TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (project_id) REFERENCES projects(id),
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (withdrawal_id) REFERENCES withdrawals(id) ON DELETE SET NULL
);

-- ตารางบันทึกประวัติการทำงานและแก้ไขข้อมูลของผู้ดูแลระบบ (Admin Audit Logs)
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

-- ตารางรายการสต๊อกแม่บ้าน (Housekeeping Daily Stock Items)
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

-- ตารางบันทึกรับเข้า/เบิกออกรายวันสต๊อกแม่บ้าน (Housekeeping Daily Logs)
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

-- Indexes
CREATE INDEX IF NOT EXISTS idx_products_code ON products(code);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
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
