# 🤖 AI Context: Stock Management System
**เอกสารสรุปภาพรวมโปรเจคสำหรับ AI Agent เพื่อทำความเข้าใจโครงสร้างและบริบทของระบบ**

> [!IMPORTANT]
> **⚠️ กฎสำคัญ: หากมีการแก้ไขโค้ดใดๆ ในโปรเจคนี้ ไม่ว่าจะเพิ่มไฟล์ใหม่ เปลี่ยนแปลงตาราง/คอลัมน์ฐานข้อมูล เพิ่ม API Route เพิ่มฟีเจอร์ หรือเปลี่ยนแปลงพฤติกรรมของระบบ ให้อัปเดตไฟล์ `AI_CONTEXT.md` นี้ให้สอดคล้องกันด้วยเสมอ** เพื่อให้ AI ที่มาทำต่อในอนาคตสามารถเข้าใจสถานะปัจจุบันได้ทันที

---

## 📌 Project Overview (ภาพรวมระบบ)
โปรเจคนี้คือ **ระบบจัดการคลังสินค้า (Stock Management System)** ที่ออกแบบมาเพื่อควบคุมการเบิก-จ่าย และรับเข้าอุปกรณ์/วัสดุช่าง เน้นการใช้งานผ่านหน้าจอเหมือนระบบ POS (มีช่องสแกนบาร์โค้ด) มี UI ที่ทันสมัย เป็นมืออาชีพ (Professional Enterprise Dark Theme) และรองรับการพิมพ์บาร์โค้ด

### ข้อมูลพื้นฐาน
- **สินค้าในระบบ:** ~1,318 รายการ (1,301 active)
- **6 หมวดหมู่:** ไฟฟ้า, ไอที, ติดตั้ง, ประปา, แอร์, อื่นๆ
- **ระบบผู้ใช้งาน:** Admin / Staff พร้อม First-time Setup
- **Default Admin:** username: `admin` / password: `admin1234`
- **Port:** `http://localhost:3000`

---

## 🛠️ Technology Stack
| เทคโนโลยี | รายละเอียด |
| :--- | :--- |
| **Backend** | Node.js + Express.js (`server.js` เป็น Entry point) |
| **Database** | SQLite ผ่าน `sql.js` (โหลด DB ขึ้น Memory → เซฟทับไฟล์ `stock.db` ทุกครั้งที่มีการเปลี่ยนแปลง) |
| **Frontend** | Vanilla HTML, CSS, JavaScript (ไม่มี Framework อย่าง React/Vue) |
| **Authentication** | JWT (`jsonwebtoken`) + `bcryptjs` — Token เก็บใน `localStorage` |
| **Barcode** | `JsBarcode` (สร้างบาร์โค้ดฝั่ง Client) |
| **XML Import** | `xml2js` (แปลงไฟล์ `.xml` จาก Excel เพื่อ Import สินค้า) |

### Dependencies (`package.json`)
```json
{
  "bcryptjs": "^3.0.3",
  "cors": "^2.8.5",
  "express": "^4.21.0",
  "jsonwebtoken": "^9.0.3",
  "sql.js": "^1.11.0",
  "xml2js": "^0.6.2"
}
```

### NPM Scripts
| Script | คำสั่ง | ใช้ทำอะไร |
| :--- | :--- | :--- |
| `npm start` | `node server.js` | รันเซิร์ฟเวอร์ (แสดง terminal) |
| `npm run import` | `node scripts/import-data.js` | Import สินค้าจาก XML |

---

## 📂 Project Structure (โครงสร้างไฟล์)
```text
/stock
 ├── AI_CONTEXT.md              # 📖 เอกสารนี้ — สรุปบริบทโปรเจคสำหรับ AI Agent
 ├── server.js                  # Backend API ทั้งหมด, Express server, Auth/Admin Middleware (~1,029 บรรทัด)
 ├── package.json               # Dependencies & scripts
 ├── patch.js                   # สคริปต์ Patch ตัวช่วยแก้ไข HTML เป็น Batch (ใช้ตอนพัฒนา)
 ├── start-background.vbs       # 🚀 ไฟล์ Double-click เพื่อสตาร์ทระบบแบบซ่อน Terminal + เปิดเบราว์เซอร์อัตโนมัติ
 ├── stop-system.bat            # 🛑 ไฟล์ปิดระบบ (taskkill node.exe)
 ├── รายการสินค้า.xml            # ข้อมูล Master สินค้า (Export จาก Excel) สำหรับ Import
 │
 ├── /database
 │    ├── db.js                 # โค้ดเชื่อมต่อ sql.js: getDb, saveDb, queryAll, queryOne, runSql, logActivity
 │    ├── schema.sql            # โครงสร้างตาราง SQL + Indexes
 │    └── stock.db              # ไฟล์ฐานข้อมูล SQLite จริง (Binary)
 │
 ├── /scripts
 │    └── import-data.js        # สคริปต์ Import สินค้าจาก XML → DB พร้อมตรรกะจัดหมวดหมู่ 6 ประเภท
 │
 └── /public                    # Frontend Files (Static, Served by Express)
      ├── index.html            # 📊 หน้า Dashboard — สถิติ, รายการเบิกล่าสุด, กราฟ
      ├── login.html            # 🔐 หน้า Login (JWT)
      ├── setup.html            # 🆕 หน้า First-time Setup — ตั้งชื่อ/รหัสผ่าน/คำถามรักษาความปลอดภัย
      ├── withdraw.html         # 🛒 หน้าเบิกสินค้า (ระบบตะกร้า POS, สแกนบาร์โค้ด, เบิกเป็น Batch)
      ├── stock-in.html         # 📥 หน้ารับเข้า/คืนสต๊อก
      ├── products.html         # 📦 หน้าจัดการสินค้า (CRUD, Filter, ลบได้เฉพาะ Admin)
      ├── technicians.html      # 👷 หน้าจัดการพนักงานช่าง (CRUD)
      ├── users.html            # 👤 หน้าจัดการผู้ใช้งาน (Admin Only — สร้าง/แก้ไข/รีเซ็ตรหัสผ่าน)
      ├── logs.html             # 📋 หน้า Audit Logs (Admin Only — ประวัติทุกการกระทำในระบบ)
      ├── barcode.html          # 🏷️ หน้าเลือกสินค้าและพิมพ์บาร์โค้ด
      ├── reports.html          # 📄 หน้าพิมพ์รายงานการเบิก (Print-friendly)
      ├── /css
      │    └── style.css        # CSS หลัก — Enterprise Dark Theme (~38KB, CSS Variables, Animations)
      └── /js
           └── app.js           # JS กลาง — Sidebar, Toast, Auth Token Intercept, User Info, Admin Menu Injection
```

---

## 🏗️ Database Schema (ฐานข้อมูล)
ระบบประกอบไปด้วย **6 ตาราง** หลัก:

### 1. `products` — ตารางสินค้า
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `code` | TEXT UNIQUE | รหัสสินค้า (ใช้สแกนบาร์โค้ด) |
| `name` | TEXT | ชื่อสินค้า |
| `quantity` | INTEGER | จำนวนคงเหลือ |
| `unit` | TEXT | หน่วยนับ |
| `category` | TEXT | หมวดหมู่ (6 ค่า — ดูหัวข้อหมวดหมู่) |
| `min_stock` | INTEGER | จุดสั่งซื้อขั้นต่ำ |
| `is_active` | BOOLEAN | 1=ใช้งาน, 0=ยกเลิก (Soft Delete) |
| `created_at` | DATETIME | UTC timestamp |
| `updated_at` | DATETIME | UTC timestamp |

### 2. `technicians` — ตารางช่าง/ผู้เบิก
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `emp_code` | TEXT UNIQUE | รหัสพนักงาน (ใช้สแกนบาร์โค้ดระบุตัวช่าง) |
| `name` | TEXT | ชื่อช่าง |
| `department` | TEXT | แผนก |
| `is_active` | BOOLEAN | 1=ใช้งาน, 0=ลาออก |
| `created_at` | DATETIME | UTC timestamp |

### 3. `users` — ตารางผู้ใช้งานระบบ
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `username` | TEXT UNIQUE | ชื่อผู้ใช้สำหรับ Login |
| `password_hash` | TEXT | รหัสผ่านที่ Hash ด้วย bcrypt |
| `name` | TEXT | ชื่อ-สกุลจริง (ตั้งตอน First-time Setup) |
| `role` | TEXT | `'admin'` หรือ `'staff'` |
| `security_question` | TEXT | คำถามรักษาความปลอดภัย (ตั้งโดยผู้ใช้เอง) |
| `security_answer` | TEXT | คำตอบ (Hash ด้วย bcrypt) |
| `is_active` | BOOLEAN | 1=ใช้งาน, 0=ระงับ |
| `is_setup_complete` | BOOLEAN | 0=ยังไม่ Activate, 1=ใช้งานสมบูรณ์ |
| `created_at` | DATETIME | UTC timestamp |

### 4. `withdrawals` — ตารางประวัติการเบิก
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `product_id` | INTEGER FK | → `products.id` |
| `technician_id` | INTEGER FK | → `technicians.id` |
| `user_id` | INTEGER FK | → `users.id` (ผู้ทำรายการ) |
| `quantity` | INTEGER | จำนวนที่เบิก |
| `returned_quantity` | INTEGER | จำนวนที่คืนแล้ว (Default: 0) |
| `note` | TEXT | หมายเหตุ |
| `created_at` | DATETIME | UTC timestamp |

### 5. `stock_in` — ตารางรับเข้า/คืนสินค้า
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `product_id` | INTEGER FK | → `products.id` |
| `user_id` | INTEGER FK | → `users.id` (ผู้ทำรายการ) |
| `withdrawal_id` | INTEGER FK | → `withdrawals.id` (ถ้าเป็นการคืนจากช่าง) |
| `quantity` | INTEGER | จำนวนที่รับเข้า |
| `note` | TEXT | หมายเหตุ |
| `created_at` | DATETIME | UTC timestamp |

### 6. `activity_logs` — ตารางบันทึกประวัติการทำงาน (Admin Audit Logs)
| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | INTEGER PK | Auto-increment ID |
| `user_id` | INTEGER FK | → `users.id` |
| `username` | TEXT | ชื่อผู้ใช้ที่กระทำ |
| `action` | TEXT | รหัสการกระทำ (เช่น `LOGIN`, `DELETE_PRODUCT`, `CREATE_USER`) |
| `action_type` | TEXT | ประเภท ภาษาไทย (เช่น `เข้าสู่ระบบ`, `ลบสินค้า`, `จัดการผู้ใช้`) |
| `description` | TEXT | รายละเอียดเหตุการณ์ |
| `details` | TEXT | JSON string ข้อมูลเพิ่มเติม |
| `ip_address` | TEXT | IP ผู้กระทำ |
| `created_at` | DATETIME | UTC timestamp |

### Indexes
```sql
idx_products_code        ON products(code)
idx_products_category    ON products(category)
idx_withdrawals_product  ON withdrawals(product_id)
idx_withdrawals_technician ON withdrawals(technician_id)
idx_withdrawals_date     ON withdrawals(created_at)
idx_stock_in_product     ON stock_in(product_id)
idx_users_username       ON users(username)
idx_activity_logs_created ON activity_logs(created_at)
idx_activity_logs_type   ON activity_logs(action_type)
```

---

## 🏷️ หมวดหมู่สินค้า (Product Categories)
ระบบใช้ **6 หมวดหมู่** ที่ชัดเจน — ค่าเหล่านี้ถูก Hardcode ทั้งใน Frontend (Dropdown Select) และ Import Script:

| หมวดหมู่ | จำนวน (โดยประมาณ) | ตัวอย่างสินค้า |
| :--- | :---: | :--- |
| **ไฟฟ้า** | ~371 | สวิตช์, ปลั๊ก, สายไฟ, เบรกเกอร์, หลอดไฟ LED, ตู้ไฟ/ตู้โหลด, โคมไฟ |
| **ไอที** | ~37 | สาย LAN (Cat5e/Cat6), HDD, กล้อง CCTV, เราเตอร์, หมึกพิมพ์, คอมพิวเตอร์ |
| **ติดตั้ง** | ~367 | ลูกบิด, กลอน, บานพับ, ซิลิโคน, ยาแนว, โถชักโครก, สุขภัณฑ์, แผ่นยิปซั่ม |
| **ประปา** | ~199 | ท่อ PVC, ข้อต่อ, ข้องอ, บอลวาล์ว, กาวทาท่อ, ก๊อกน้ำ, มิเตอร์น้ำ |
| **แอร์** | ~65 | น้ำยาแอร์ (R32/R410/R22), แคปรัน, ท่อทองแดง, ยางรองแอร์, เกจวัดน้ำยา |
| **อื่นๆ** | ~262 | เครื่องมือช่าง, เสื้อผ้า/ยูนิฟอร์ม, สี, ทินเนอร์, เหล็ก, อะไหล่ยานยนต์ |

> **สำคัญ:** ถ้าจะเพิ่มหมวดหมู่ใหม่ ต้องแก้ทั้ง 3 จุด:
> 1. `products.html` — Dropdown ตัวกรอง (`loadCategories()`) และ Dropdown ฟอร์ม (`productCategory`)
> 2. `scripts/import-data.js` — ฟังก์ชัน `getCategory(code, name)`
> 3. อัปเดตไฟล์ `AI_CONTEXT.md` นี้

---

## 🌐 API Routes ทั้งหมด

### 🔐 Authentication (ไม่ต้อง Login)
| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/login` | เข้าสู่ระบบ → ส่งกลับ JWT Token |
| `POST` | `/api/auth/forgot-password` | ส่ง username → รับคำถามรักษาความปลอดภัย |
| `POST` | `/api/auth/reset-password` | ตอบคำถาม + รหัสใหม่ → รีเซ็ตรหัสผ่าน |

### 🔧 Auth Setup (ต้อง Login แต่ยังไม่ Activate)
| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/setup` | ตั้งชื่อจริง, เปลี่ยนรหัสผ่าน, ตั้งคำถามรักษาความปลอดภัย → Activate บัญชี |

### 📦 Products (ต้อง Login)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/products` | ดึงรายการสินค้า (รองรับ `?search=`, `?category=`, `?page=`, `?limit=`) |
| `GET` | `/api/products/categories` | ดึงรายชื่อหมวดหมู่ทั้งหมด + จำนวนในแต่ละหมวด |
| `GET` | `/api/products/lookup/:code` | ค้นหาสินค้าด้วยรหัส (สำหรับหน้ารับเข้า) |
| `GET` | `/api/products/:id` | ดึงข้อมูลสินค้ารายตัว |
| `POST` | `/api/products` | เพิ่มสินค้าใหม่ |
| `PUT` | `/api/products/:id` | แก้ไขสินค้า |
| `DELETE` | `/api/products/:id` | ❌ ลบสินค้า (**Admin Only** — ใช้ `requireAdmin` middleware) |

### 👷 Technicians (ต้อง Login)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/technicians` | ดึงรายชื่อช่าง |
| `POST` | `/api/technicians` | เพิ่มช่างใหม่ |
| `PUT` | `/api/technicians/:id` | แก้ไขข้อมูลช่าง |

### 👤 Users (**Admin Only** ทุก Route)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/users` | ดึงรายชื่อผู้ใช้ทั้งหมด |
| `POST` | `/api/users` | สร้างผู้ใช้ใหม่ (สร้างแค่ username + password ชั่วคราว, `is_setup_complete = 0`) |
| `PUT` | `/api/users/:id` | แก้ไข/ระงับ/รีเซ็ตรหัสผ่าน |

### 🔍 Scan / เบิก / รับเข้า (ต้อง Login)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/scan/:code` | Smart Scan — เช็คว่าเป็นรหัสพนักงาน หรือรหัสสินค้า |
| `POST` | `/api/withdraw/batch` | เบิกสินค้าแบบตะกร้า (หลายรายการพร้อมกัน) |
| `POST` | `/api/withdraw` | เบิกสินค้ารายชิ้น |
| `GET` | `/api/withdrawals` | ดึงประวัติการเบิก (รองรับ filter วันที่/ช่าง/สินค้า) |
| `POST` | `/api/stock-in` | รับเข้า/คืนสต๊อก |

### 📊 Reports & Dashboard (ต้อง Login)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/reports/dashboard` | ข้อมูลสรุป Dashboard (จำนวนสินค้า, ยอดเบิก, สต็อกต่ำ ฯลฯ) |
| `GET` | `/api/reports/low-stock` | รายการสินค้าที่ต่ำกว่า min_stock |
| `GET` | `/api/reports/daily` | รายงานการเบิกรายวัน/ช่วงวัน |

### 📋 Audit Logs (**Admin Only**)
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/logs` | ดึงประวัติการกระทำทั้งหมด (filter ด้วย `action_type`, `search`, `page`) |
| `GET` | `/api/logs/stats` | สถิติ Logs (จำนวนตามประเภท) |

### Catch-all
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `*` | Fallback → redirect ไป `index.html` |

---

## 👤 ระบบผู้ใช้งาน (User Management)

### บทบาท (Roles)
| Role | สิทธิ์ |
| :--- | :--- |
| `admin` | เข้าถึงทุกเมนู รวมถึง: จัดการผู้ใช้, ลบสินค้า, ดู Audit Logs |
| `staff` | เข้าถึงเมนูพื้นฐาน: Dashboard, เบิก, รับเข้า, จัดการสินค้า (เพิ่ม/แก้ไข, ลบไม่ได้), ช่าง, บาร์โค้ด, รายงาน |

### First-time Setup Flow
1. Admin สร้างบัญชีใหม่ → ได้ `username` + `password` ชั่วคราว (บัญชีจะมี `is_setup_complete = 0`)
2. ผู้ใช้ Login ครั้งแรก → ระบบตรวจจับ `is_setup_complete === 0` → Redirect ไป `/setup.html`
3. ผู้ใช้ตั้ง: **ชื่อจริง**, **รหัสผ่านใหม่**, **คำถาม-คำตอบรักษาความปลอดภัย** (ผู้ใช้พิมพ์คำถามเอง)
4. เมื่อกด Submit → `is_setup_complete = 1` → บัญชี Activate สมบูรณ์ → Login ใหม่

### ลืมรหัสผ่าน Flow
1. กดลืมรหัส → ใส่ `username`
2. ระบบดึง `security_question` ของ user มาแสดง
3. ผู้ใช้ตอบคำถาม + ตั้งรหัสใหม่
4. ระบบเช็คคำตอบ (bcrypt compare) → ถ้าถูก จะอัปเดต `password_hash` ใหม่

---

## ⚙️ Core Logic & Gotchas (ข้อควรระวังสำหรับ AI ที่มาทำต่อ)

### 1. การบันทึก Database (`sql.js`) — ⚠️ สำคัญมาก
- เนื่องจากเราใช้ `sql.js` ฐานข้อมูลจะถูกโหลดเข้า Memory ตอนสตาร์ทเซิร์ฟเวอร์
- ทุกๆ ครั้งที่เรียกคำสั่ง `runSql()` (ใน `db.js`) ฟังก์ชันจะสั่ง `db.export()` และเขียนทับลงไฟล์ `stock.db`
- **⚠️ BUG FIX ที่ต้องรักษาไว้:** ใน `runSql()` ต้อง**อ่านค่า `changes` และ `lastId` ก่อนเรียก `saveDb()`** เพราะ `db.export()` ข้างใน `saveDb()` จะรันคำสั่ง SQLite ภายในที่ทำให้ `last_insert_rowid()` รีเซ็ตเป็น 0 — ห้ามย้ายลำดับนี้!

```javascript
// ✅ ลำดับที่ถูกต้อง (ปัจจุบัน):
function runSql(sql, params = []) {
  db.run(sql, safeParams);
  const changes = db.getRowsModified();          // อ่านก่อน
  const lastIdRow = queryOne('SELECT last_insert_rowid() as id');  // อ่านก่อน
  const lastId = lastIdRow ? lastIdRow.id : 0;
  saveDb();                                       // เซฟทีหลัง
  return { changes, lastId };
}
```

### 2. Authentication (การป้องกัน API)
- ใช้ JWT Token เก็บไว้ที่ `localStorage` ของเบราว์เซอร์ (`stock_token`)
- ในไฟล์ `app.js` มีการ **Override ฟังก์ชัน `window.fetch`** ให้แนบ Header `Authorization: Bearer <token>` ไปกับทุก Request ถ้าได้สถานะ `401` หรือ `403` จะถูกเตะไปที่ `login.html`
- ฝั่ง Server (`server.js`) มี Middleware ป้องกันครอบทุกๆ Route ที่ขึ้นต้นด้วย `/api/` (ยกเว้น `auth/login`, `auth/forgot-password`, `auth/reset-password`)
- Route ที่ต้องการสิทธิ์ Admin จะใส่ `requireAdmin` middleware เพิ่มเติม

### 3. Timezone Issue (การแสดงผลเวลา)
- SQLite เก็บคอลัมน์ `created_at` แบบ `CURRENT_TIMESTAMP` ซึ่งเป็นเวลา **UTC**
- ในการส่งให้หน้าเว็บแสดงผล ฝั่ง Frontend จะต้องมีโค้ดแปลงโดยเพิ่มตัว `'Z'` ต่อท้ายก่อนนำไปใส่ใน `new Date()` เสมอ:
```javascript
new Date(w.created_at.replace(' ', 'T') + 'Z')
```

### 4. UI/UX Design Concept
- การทำ UI ใหม่ต้องอ้างอิง `style.css` เป็นหลัก
- ใช้ **Professional Enterprise Theme** รองรับทั้ง **Dark Mode** (default) และ **Light Mode**
- Dark Theme: โทนสีเข้ม น้ำเงิน-กรม พร้อม Gradient, Glassmorphism
- Light Theme: โทนขาว/เทาอ่อน (Slate 50-100) — ใช้ CSS selector `[data-theme="light"]` บน `<html>`
- ธีมถูกเก็บใน `localStorage` key `stock_theme` (`'light'` / `'dark'`)
- ปุ่มสลับธีมอยู่ที่: มุมขวาบนของทุกหน้า (Floating Button)
- ถ้าเพิ่ม component ใหม่ที่ hardcode สี ต้องเพิ่ม `[data-theme="light"]` override ใน `style.css` ด้วย
- ห้ามใช้ดีไซน์แบบ Minimal เกินไป — ต้องมีความ Professional
- หน้ารายงาน (`reports.html`) มี CSS `@media print` สำหรับการพิมพ์กระดาษ

### 5. Admin Audit Logging (`logActivity`)
- ทุกการกระทำที่สำคัญในระบบจะถูกบันทึกลง `activity_logs` ผ่านฟังก์ชัน `logActivity()` ใน `db.js`
- ถ้าเพิ่ม API ใหม่ที่มีการเปลี่ยนแปลงข้อมูล ให้เรียก `logActivity()` ด้วยเสมอ
- Parameters: `{ userId, username, action, actionType, description, details (object), ip }`

### 6. Admin Menu Injection (Dynamic Sidebar)
- เมนู "จัดการผู้ใช้งาน" และ "ประวัติระบบ (Audit Logs)" จะถูก Inject เข้า Sidebar โดย `app.js` เมื่อ user มี `role === 'admin'` เท่านั้น
- ไม่ได้ Hardcode ใน HTML → ถ้าจะเพิ่มเมนู Admin ใหม่ ต้องแก้ที่ `app.js` ส่วน `// Inject Admin Menu`

### 7. Database Migration (Auto-run)
- ไฟล์ `db.js` ฟังก์ชัน `getDb()` มี Migration ที่จะรันอัตโนมัติตอนสตาร์ทเซิร์ฟเวอร์:
  - เพิ่มคอลัมน์ `emp_code` ใน `technicians` (ถ้ายังไม่มี)
  - เพิ่มคอลัมน์ `user_id` ใน `withdrawals` และ `stock_in` (ถ้ายังไม่มี)
  - เพิ่มคอลัมน์ `security_question`, `security_answer`, `is_setup_complete` ใน `users` (ถ้ายังไม่มี)
  - สร้างตาราง `activity_logs` (ถ้ายังไม่มี)
  - Seed บัญชี Admin เริ่มต้น (ถ้ายังไม่มี user — username: `admin`, password: `123456`)

---

## 🚀 ฟีเจอร์เด่น

### Smart Scan (POS)
- ในหน้าเบิกสินค้า เมื่อยิงบาร์โค้ด API `/api/scan/:code` จะไปเช็คก่อนว่าเป็น รหัสพนักงาน (เพื่อระบุตัวช่าง) หรือรหัสสินค้า (เพื่อเพิ่มลงตะกร้า) ทำให้ทำงานได้ไหลลื่นมาก

### Batch Withdraw (ตะกร้า)
- สแกนช่าง → สแกนสินค้าหลายชิ้นลงตะกร้า → กด "ยืนยันการเบิก" ครั้งเดียว → บันทึกทุกรายการพร้อมกัน

### Batch Barcode Printing
- หน้าพิมพ์บาร์โค้ด (`barcode.html`) รองรับการดึงข้อมูลทั้งหมดมาพิมพ์ทีเดียวรวด

### Return Stock
- การคืนของที่เบิกเกิน → ใช้เมนู "รับเข้า/คืนสต๊อก" (`stock-in.html`) ใส่จำนวน + หมายเหตุ

### Admin Product Delete
- เฉพาะ Admin เท่านั้นที่สามารถลบสินค้าได้ มี Modal ยืนยันก่อนลบ
- ถ้าสินค้ามีประวัติการเบิก ระบบจะใช้ Soft Delete (`is_active = 0`) เพื่อรักษาประวัติ

### Complete Audit Trail
- ทุกการกระทำที่สำคัญ (Login, เพิ่ม/แก้ไข/ลบสินค้า, เบิก, รับเข้า, จัดการช่าง, จัดการผู้ใช้, รีเซ็ตรหัสผ่าน) จะถูกบันทึกลง `activity_logs` พร้อม IP, เวลา, และรายละเอียด

### Dark / Light Mode Toggle
- ระบบรองรับ 2 ธีม: Dark (default) และ Light
- ค่าธีมเก็บใน `localStorage` key `stock_theme`
- ฟังก์ชันหลัก: `initTheme()`, `toggleTheme()`, `updateThemeButtons()` อยู่ใน `app.js`
- CSS ใช้ selector `[data-theme="light"]` override บน `<html>` element
- ปุ่มสลับ: เป็นปุ่มลอยมุมขวาบน `.theme-toggle-corner` ในทุกหน้า (Inject ผ่าน `app.js` หรือ Hardcode ใน HTML)
- Transition แบบนุ่มนวลด้วย class `.theme-transition` ที่เพิ่ม/ลบชั่วคราว

---

## 🖥️ การติดตั้งและรัน

### ติดตั้งครั้งแรก
```bash
npm install
```

### รันระบบ
**แบบที่ 1: รันปกติ (เห็น Terminal)**
```bash
npm start
```
จากนั้นเปิดเบราว์เซอร์ไปที่ `http://localhost:3000`

**แบบที่ 2: Double-click `start-background.vbs`**
- จะรัน `node server.js` แบบซ่อน Terminal (ไม่ขึ้นหน้าจอดำ)
- รอ 2 วินาทีแล้วเปิดเบราว์เซอร์อัตโนมัติไปที่ `http://localhost:3000`

### หยุดระบบ
- Double-click `stop-system.bat` → จะ `taskkill /F /IM node.exe` ปิดทุก Node process

---

## 🔄 กฎการอัปเดตไฟล์นี้ (Maintenance Rules)

> **เมื่อใดก็ตามที่มีการเปลี่ยนแปลงโค้ดในโปรเจค ให้อัปเดตหัวข้อที่เกี่ยวข้องในไฟล์นี้ด้วย:**

| เมื่อ... | ต้องอัปเดตหัวข้อ |
| :--- | :--- |
| เพิ่ม/ลบไฟล์ | `📂 Project Structure` |
| เพิ่ม/แก้ไขตาราง/คอลัมน์ใน DB | `🏗️ Database Schema` + `schema.sql` |
| เพิ่ม/แก้ไข API Route | `🌐 API Routes ทั้งหมด` |
| เพิ่ม/แก้ไขหมวดหมู่สินค้า | `🏷️ หมวดหมู่สินค้า` |
| เพิ่ม/แก้ไข Dependencies | `🛠️ Technology Stack` |
| เปลี่ยนพฤติกรรมระบบ / แก้ Bug สำคัญ | `⚙️ Core Logic & Gotchas` |
| เพิ่มฟีเจอร์ใหม่ | `🚀 ฟีเจอร์เด่น` |
| เปลี่ยน Role / สิทธิ์ผู้ใช้ | `👤 ระบบผู้ใช้งาน` |
| เพิ่ม Migration ใหม่ใน `db.js` | `Database Migration` ใน Gotchas |
