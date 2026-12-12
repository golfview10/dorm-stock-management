/**
 * Import data from รายการสินค้า.xml into SQLite database
 */
const fs = require('fs');
const path = require('path');
const { parseString } = require('xml2js');
const { getDb, saveDb, closeDb, queryAll, runSql } = require('../database/db');

// Category mapping based on product code prefix
// Category classification based on user's 6 standard categories: ไฟฟ้า, ไอที, ติดตั้ง, ประปา, แอร์, อื่นๆ
function getCategory(code, name) {
  const pCode = (code || '').toUpperCase();
  const pName = (name || '').toLowerCase();

  // 1. แอร์
  if (
    pName.includes('แอร์') ||
    pName.includes('r-32') || pName.includes('r32') ||
    pName.includes('r-410') || pName.includes('r410') ||
    pName.includes('r-22') || pName.includes('r22') ||
    pName.includes('ท่อทองแดง') || pName.includes('ลวดเชื่อมเงิน') ||
    pName.includes('ดรายเออร์') || pName.includes('แคปทิ้ว') ||
    pName.includes('คอยล์เย็น') || pName.includes('คอยล์ร้อน') ||
    pName.includes('เกจวัดน้ำยา') || pName.includes('เกจ์วัดน้ำยา') || pName.includes('เกย์วัดน้ำยา') ||
    pName.includes('ยางรองแอร์') || pName.includes('ขาแขวนแอร์') ||
    pName.includes('รางครอบท่อ') || pName.includes('แฟร์นัท') ||
    pName.includes('เบรกเกอร์แอร์') || pName.includes('ฟิลเตอร์แอร์') ||
    pName.includes('รีโมทแอร์')
  ) return 'แอร์';

  // 2. ไอที
  if (
    pCode.startsWith('ITA') ||
    pName.includes('hdd ') || pName.includes('harddisk') ||
    pName.includes('printer') || pName.includes('หมึก') ||
    pName.includes('กล้องวงจรปิด') || pName.includes('hikvision') || pName.includes('hivision') ||
    pName.includes('d-link') || pName.includes('สวิตซ์ฮับ') || pName.includes('switch hub') ||
    pName.includes('fiber ') || pName.includes('ram ') || pName.includes('ddr3') || pName.includes('ddr4') ||
    pName.includes('router') || pName.includes('access point') || pName.includes('สายแลน') ||
    pName.includes('cat5') || pName.includes('cat6') || pName.includes('rj45') ||
    pName.includes('คอมพิวเตอร์') || pName.includes('คีย์บอร์ด') || pName.includes('เมาส์') ||
    pName.includes('การ์ด rfid') || pName.includes('คีย์การ์ด') || pName.includes('ups ') ||
    pName.includes('hdmi') || pName.includes('vga') || pName.includes('จอคอม')
  ) return 'ไอที';

  // 3. ประปา
  if (
    pCode.startsWith('WC') || pCode.startsWith('WE') || pCode.startsWith('WG') || 
    pCode.startsWith('WP') || pCode.startsWith('WT') || pCode.startsWith('XW') ||
    (pCode.startsWith('W') && !pCode.startsWith('W0') && !pCode.startsWith('W1') && !pName.includes('ห้องน้ำ')) ||
    pName.includes('ท่อ pvc') || pName.includes('ท่อพีวีซี') || pName.includes('ท่อ pe') || pName.includes('ท่อ hdpe') ||
    pName.includes('ข้องอ') || pName.includes('สามทาง') || pName.includes('สี่ทาง') ||
    pName.includes('ข้อต่อตรง') || pName.includes('ข้อต่อเกลียว') || pName.includes('ลดเหลี่ยม') ||
    pName.includes('นิปเปิ้ล') || pName.includes('ยูเนี่ยน') || pName.includes('ยูเนียน') ||
    pName.includes('ฝาครอบ pvc') || pName.includes('ปลั๊กอุด') ||
    pName.includes('บอลวาล์ว') || pName.includes('เกทวาล์ว') || pName.includes('เช็ควาล์ว') ||
    pName.includes('วาล์วน้ำ') || pName.includes('สต๊อปวาล์ว') ||
    pName.includes('น้ำยาประสานท่อ') || pName.includes('กาวทาท่อ') || pName.includes('เทปพันเกลียว') ||
    pName.includes('กิ๊บรัดท่อ') || pName.includes('แคล้มรัดท่อ') ||
    pName.includes('มิเตอร์น้ำ') || pName.includes('ปั๊มน้ำ') || pName.includes('ลูกลอย')
  ) return 'ประปา';

  // 4. ติดตั้ง
  if (
    pCode.startsWith('I') || pCode.startsWith('TD') || pCode.startsWith('TC') || 
    pCode.startsWith('TF') || pCode.startsWith('TH') || pCode.startsWith('TT') ||
    pCode.startsWith('TR') || pCode.startsWith('D') || pCode.startsWith('T') ||
    pName.includes('ลูกบิด') || pName.includes('ยาแนว') || pName.includes('โถชักโครก') ||
    pName.includes('ชักโครก') || pName.includes('โถปัสสาวะ') || pName.includes('อ่างล้างหน้า') ||
    pName.includes('อ่างล้างจาน') || pName.includes('ซิงค์') || pName.includes('ก๊อก') ||
    pName.includes('สายชำระ') || pName.includes('หัวชำระ') || pName.includes('ฝักบัว') ||
    pName.includes('ฟลัชวาล์ว') || pName.includes('ฝารองนั่ง') || pName.includes('บานพับ') ||
    pName.includes('กลอน') || pName.includes('กุญแจ') || pName.includes('มือจับ') ||
    pName.includes('โช้คอัพ') || pName.includes('ซิลิโคน') || pName.includes('กาวตะปู') ||
    pName.includes('พุก') || pName.includes('สกรู') || pName.includes('น็อต') ||
    pName.includes('ประตู') || pName.includes('หน้าต่าง') || pName.includes('มุ้งลวด') ||
    pName.includes('กระเบื้อง') || pName.includes('บัวเชิงผนัง') || pName.includes('คิ้วกระเบื้อง') ||
    pName.includes('กระจก') || pName.includes('ชั้นวางในห้องน้ำ') || pName.includes('ราวแขวน') ||
    pName.includes('ที่ใส่กระดาษ') || pName.includes('กล่องสบู่') || pName.includes('ผ้าม่าน') ||
    pName.includes('รางม่าน') || pName.includes('แผ่นยิปซั่ม') || pName.includes('ซีลาย') ||
    pName.includes('สมาร์ทบอร์ด') || pName.includes('ไม้อัด') || pName.includes('พื้น spc') ||
    pName.includes('ฉากกั้น') || pName.includes('ท่อน้ำทิ้ง') || pName.includes('สะดือ')
  ) return 'ติดตั้ง';

  // 5. ไฟฟ้า
  if (
    pCode.startsWith('F') || pCode.startsWith('LW') ||
    pName.includes('สายไฟ') || pName.includes('หลอดไฟ') || pName.includes('led') ||
    pName.includes('โคมไฟ') || pName.includes('สวิตช์') || pName.includes('สวิทช์') ||
    pName.includes('ปลั๊ก') || pName.includes('เต้ารับ') || pName.includes('เต้าเสียบ') ||
    pName.includes('เบรกเกอร์') || pName.includes('ตู้โหลด') || pName.includes('consumer') ||
    pName.includes('บัลลาสต์') || pName.includes('สตาร์ทเตอร์') || pName.includes('ฟิวส์') ||
    pName.includes('เทปพันสายไฟ') || pName.includes('ท่อร้อยสาย') || pName.includes('บล็อกลอย') ||
    pName.includes('บ็อกซ์ฝัง') || pName.includes('แคล้มก้ามปู') || pName.includes('ข้อต่อสายไฟ') ||
    pName.includes('ลูกถ้วย') || pName.includes('วายนัท') || pName.includes('หางปลา') ||
    pName.includes('คัทเอาท์') || pName.includes('แมกเนติก') || pName.includes('สปอร์ตไลท์') ||
    pName.includes('ดาวน์ไลท์') || pName.includes('สปอตไลท์') || pName.includes('ฟลูออเรสเซนต์') ||
    pName.includes('ไฟฉุกเฉิน') || pName.includes('ถ่านพานา') || pName.includes('ถ่านaa') || pName.includes('ถ่าน aaa')
  ) return 'ไฟฟ้า';

  // 6. อื่นๆ
  return 'อื่นๆ';
}

// Check if product name indicates it's cancelled/discontinued
function isDiscontinued(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  return lower.includes('ยกเลิก') || lower.includes('หมดยกเลิก') || lower.includes('รอยกเลิก');
}

async function importData() {
  const xmlPath = path.join(__dirname, '..', 'รายการสินค้า.xml');
  
  if (!fs.existsSync(xmlPath)) {
    console.error('❌ ไม่พบไฟล์ รายการสินค้า.xml');
    process.exit(1);
  }

  console.log('📂 กำลังอ่านไฟล์ XML...');
  const xmlData = fs.readFileSync(xmlPath, 'utf8');

  console.log('🔄 กำลัง parse XML...');
  
  parseString(xmlData, { explicitArray: false }, async (err, result) => {
    if (err) {
      console.error('❌ Error parsing XML:', err);
      process.exit(1);
    }

    try {
      const db = await getDb();

      // Get rows from the worksheet
      const worksheet = result.Workbook.Worksheet;
      const table = worksheet.Table;
      const rows = Array.isArray(table.Row) ? table.Row : [table.Row];

      console.log(`📊 พบ ${rows.length} แถว (รวม header)`);

      // Skip header row (first row)
      let imported = 0;
      let skipped = 0;
      let discontinued = 0;

      // Prepare insert statement
      for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        if (!row || !row.Cell) continue;

        const cells = Array.isArray(row.Cell) ? row.Cell : [row.Cell];
        
        // Extract cell values
        let code = '';
        let name = '';
        let quantity = 0;
        let unit = '';

        // Parse cells - handle ss:Index attribute for sparse columns
        let cellIndex = 0;
        for (const cell of cells) {
          // Check if cell has explicit index
          const explicitIndex = cell.$ && cell.$['ss:Index'] ? parseInt(cell.$['ss:Index']) - 1 : cellIndex;
          cellIndex = explicitIndex;

          const data = cell.Data;
          let value = '';
          if (data) {
            if (typeof data === 'string') {
              value = data;
            } else if (data._) {
              value = data._;
            } else if (data.$) {
              // Check type
              value = data._ || '';
            }
          }

          switch (cellIndex) {
            case 0: code = value.trim(); break;
            case 1: name = value.trim(); break;
            case 2: quantity = parseInt(value) || 0; break;
            case 3: unit = value.trim(); break;
          }
          cellIndex++;
        }

        if (!code || !name) {
          skipped++;
          continue;
        }

        const category = getCategory(code);
        const isActive = isDiscontinued(name) ? 0 : 1;
        if (!isActive) discontinued++;

        try {
          runSql(
            `INSERT OR REPLACE INTO products (code, name, quantity, unit, category, is_active) 
             VALUES (?, ?, ?, ?, ?, ?)`,
            [code, name, quantity, unit, category, isActive]
          );
          imported++;
        } catch (e) {
          console.warn(`⚠️ ข้ามรายการ ${code}: ${e.message}`);
          skipped++;
        }
      }

      saveDb();
      
      console.log('');
      console.log('✅ นำเข้าข้อมูลเสร็จสิ้น!');
      console.log(`   📦 นำเข้าสำเร็จ: ${imported} รายการ`);
      console.log(`   🚫 ยกเลิก/ไม่ใช้: ${discontinued} รายการ`);
      console.log(`   ⏭️  ข้าม: ${skipped} รายการ`);
      
      // Show summary by category
      const categories = queryAll(
        `SELECT category, COUNT(*) as count, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active 
         FROM products GROUP BY category ORDER BY count DESC`
      );
      
      console.log('');
      console.log('📊 สรุปตามหมวดหมู่:');
      categories.forEach(cat => {
        console.log(`   ${cat.category}: ${cat.count} รายการ (ใช้งาน ${cat.active})`);
      });

      closeDb();
    } catch (e) {
      console.error('❌ Error importing:', e);
      closeDb();
      process.exit(1);
    }
  });
}

importData();
