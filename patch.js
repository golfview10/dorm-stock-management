const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, 'public');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.html'));

for (const file of files) {
  if (file === 'stock-in.html') continue;
  
  const p = path.join(dir, file);
  let content = fs.readFileSync(p, 'utf8');
  
  // Fix Dates: SQLite stores as UTC locally (e.g. 2026-09-06 04:27:00), parsing directly treats as local time
  // SQLite format: YYYY-MM-DD HH:MM:SS (which replaces ' ' with 'T' and appends 'Z' to be parsed correctly as UTC)
  
  content = content.replace(/new Date\(w\.created_at\)/g, "new Date(w.created_at.replace(' ', 'T') + 'Z')");
  
  // Add sidebar link if not present
  if (content.includes('เบิกสินค้า') && !content.includes('stock-in.html')) {
    content = content.replace(
      /(<a href="\/withdraw\.html"[^>]*>.*?<\/a>)/s,
      '$1\n          <a href="/stock-in.html" class="nav-item"><span class="nav-icon">📥</span> รับเข้า/คืนสต๊อก</a>'
    );
  }
  
  fs.writeFileSync(p, content);
}
console.log('Sidebar and dates updated successfully.');
