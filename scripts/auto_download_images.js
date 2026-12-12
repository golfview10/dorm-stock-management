const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { getDb, saveDb, queryAll } = require('../database/db');

const UPLOADS_DIR = path.join(__dirname, '../public/uploads/products');
const CONCURRENCY = 8;

async function downloadImage(url, destPath) {
  const response = await axios({
    url,
    method: 'GET',
    responseType: 'arraybuffer',
    timeout: 8000,
    maxContentLength: 8 * 1024 * 1024,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    }
  });

  const contentType = String(response.headers['content-type'] || '').toLowerCase();
  if (contentType && !contentType.startsWith('image/')) {
    throw new Error(`Not an image (${contentType})`);
  }

  const buf = Buffer.from(response.data);
  if (buf.length < 1024) {
    throw new Error('Image too small / invalid');
  }

  fs.writeFileSync(destPath, buf);
}

async function searchBingImages(query) {
  try {
    const res = await axios.get('https://www.bing.com/images/search?q=' + encodeURIComponent(query), {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      },
      timeout: 8000
    });
    const matches = [...res.data.matchAll(/murl&quot;:&quot;(https?:\/\/[^&]+)/g)].map(m => m[1]);
    return matches.slice(0, 4);
  } catch (_) {
    return [];
  }
}

async function main() {
  console.log('Starting Auto Download Images for all missing products...');
  const db = await getDb();

  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  const products = queryAll("SELECT id, code, name FROM products WHERE image_url IS NULL OR TRIM(image_url) = '' ORDER BY id ASC");
  console.log(`Found ${products.length} products without images.`);

  if (products.length === 0) {
    console.log('All products already have images!');
    return;
  }

  let index = 0;
  let successCount = 0;
  let failCount = 0;
  let processed = 0;

  async function worker() {
    while (index < products.length) {
      const p = products[index++];
      const urls = await searchBingImages(p.name);
      let saved = false;

      for (const imgUrl of urls) {
        let ext = imgUrl.split('.').pop().split(/#|\?/)[0].toLowerCase();
        if (!['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) {
          ext = 'jpg';
        }
        const fileName = `auto_${p.id}_${Date.now()}.${ext}`;
        const destPath = path.join(UPLOADS_DIR, fileName);

        try {
          await downloadImage(imgUrl, destPath);
          const dbPath = `/uploads/products/${fileName}`;
          db.run('UPDATE products SET image_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [dbPath, p.id]);
          successCount++;
          saved = true;
          break;
        } catch (_) {
          try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (__) {}
        }
      }

      if (!saved) {
        failCount++;
      }

      processed++;
      if (processed % 50 === 0 || processed === products.length) {
        saveDb();
        console.log(`Progress: ${processed}/${products.length} (success: ${successCount}, failed: ${failCount})`);
      }
    }
  }

  const workers = Array.from({ length: CONCURRENCY }, () => worker());
  await Promise.all(workers);
  saveDb();

  console.log(`\nDONE! Success: ${successCount}, Failed: ${failCount}`);
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error(err);
    process.exit(1);
  });
