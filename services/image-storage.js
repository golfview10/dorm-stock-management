const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { loadDbConfig, DEFAULT_STORAGE_BUCKET } = require('../database/config');

let cachedClient = null;
let cachedKeySignature = '';

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif'
};

function inferMimeType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}

function normalizeMatchKey(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function computeBufferSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function getSupabaseClient(cfg) {
  if (!cfg.supabaseUrl || !cfg.supabaseServiceKey) return null;
  const sig = `${cfg.supabaseUrl}|${cfg.supabaseServiceKey}`;
  if (cachedClient && cachedKeySignature === sig) {
    return cachedClient;
  }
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
  cachedClient = createClient(cfg.supabaseUrl, cfg.supabaseServiceKey, options);
  cachedKeySignature = sig;
  return cachedClient;
}

function getStorageStatus() {
  const cfg = loadDbConfig();
  const bucket = cfg.storageBucket || DEFAULT_STORAGE_BUCKET;
  const configured = Boolean(cfg.supabaseUrl && cfg.supabaseServiceKey);
  const enabled = cfg.mode === 'online' && configured;
  return {
    enabled,
    configured,
    mode: cfg.mode,
    supabaseUrl: cfg.supabaseUrl,
    bucket
  };
}

function getPublicImageUrl(filename, cfgOverride) {
  const cfg = cfgOverride || loadDbConfig();
  const bucket = cfg.storageBucket || DEFAULT_STORAGE_BUCKET;
  const safeName = path.basename(String(filename || ''));
  return `${cfg.supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/${bucket}/${encodeURIComponent(safeName)}`;
}

/**
 * Uploads a product image to Supabase Storage when in Online mode with Storage configured.
 * Always keeps the local file intact as immediate disk cache.
 */
async function uploadProductImage(filePath, filename, mimeType) {
  const safeName = path.basename(String(filename || path.basename(filePath)));
  const cfg = loadDbConfig();
  const bucket = cfg.storageBucket || DEFAULT_STORAGE_BUCKET;
  const contentType = mimeType || inferMimeType(safeName);

  if (cfg.mode !== 'online') {
    return {
      ok: true,
      uploadedToCloud: false,
      mode: 'local',
      filename: safeName,
      publicUrl: null,
      mediaUrl: `/uploads/products/${encodeURIComponent(safeName)}`
    };
  }

  const client = getSupabaseClient(cfg);
  if (!client) {
    return {
      ok: true,
      uploadedToCloud: false,
      mode: 'online',
      filename: safeName,
      publicUrl: null,
      mediaUrl: `/uploads/products/${encodeURIComponent(safeName)}`,
      warning: 'ยังไม่ได้ตั้งค่า SUPABASE_SERVICE_KEY จึงบันทึกเฉพาะไฟล์ในเครื่อง'
    };
  }

  const fileBuffer = fs.readFileSync(filePath);
  const { error } = await client.storage.from(bucket).upload(safeName, fileBuffer, {
    contentType,
    cacheControl: '31536000',
    upsert: true
  });

  if (error) {
    throw new Error(`อัปโหลดรูปภาพขึ้น Supabase Storage ไม่สำเร็จ: ${error.message}`);
  }

  return {
    ok: true,
    uploadedToCloud: true,
    mode: 'online',
    filename: safeName,
    publicUrl: getPublicImageUrl(safeName, cfg),
    mediaUrl: `/api/media/products/${encodeURIComponent(safeName)}`
  };
}

/**
 * Deduplicates product images by SHA-256 content hash across all projects.
 * Reuses existing image_url if identical bytes already exist in shared_product_images;
 * otherwise uploads once and registers metadata in shared_product_images.
 */
async function uploadOrReuseProductImage({ filePath, filename, mimeType, code, name, queryOne, runSql }) {
  const safeName = path.basename(String(filename || path.basename(filePath)));
  const buffer = fs.readFileSync(filePath);
  const contentHash = computeBufferSha256(buffer);
  const fileSize = buffer.length;
  const matchCode = normalizeMatchKey(code) || null;
  const matchName = normalizeMatchKey(name) || null;

  if (typeof queryOne === 'function') {
    try {
      const existing = await queryOne(
        'SELECT filename, image_url FROM shared_product_images WHERE content_hash = ? LIMIT 1',
        [contentHash]
      );
      if (existing && existing.image_url) {
        // Remove duplicate newly uploaded temp file if its filename differs from canonical file
        if (existing.filename !== safeName) {
          try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          } catch (_) {}
        }
        return {
          ok: true,
          deduplicated: true,
          uploadedToCloud: false,
          filename: existing.filename,
          mediaUrl: existing.image_url,
          image_url: existing.image_url,
          contentHash,
          fileSize
        };
      }
    } catch (err) {
      console.warn('⚠️ shared_product_images dedup lookup skipped:', err.message);
    }
  }

  const uploadRes = await uploadProductImage(filePath, safeName, mimeType);
  const finalUrl = uploadRes.mediaUrl;

  if (typeof runSql === 'function') {
    try {
      await runSql(
        `INSERT INTO shared_product_images (filename, image_url, content_hash, match_code, match_name, file_size)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (filename) DO UPDATE SET
           image_url = EXCLUDED.image_url,
           content_hash = COALESCE(EXCLUDED.content_hash, shared_product_images.content_hash),
           match_code = COALESCE(EXCLUDED.match_code, shared_product_images.match_code),
           match_name = COALESCE(EXCLUDED.match_name, shared_product_images.match_name),
           file_size = CASE WHEN EXCLUDED.file_size > 0 THEN EXCLUDED.file_size ELSE shared_product_images.file_size END`,
        [safeName, finalUrl, contentHash, matchCode, matchName, fileSize]
      );
    } catch (err) {
      console.warn('⚠️ Failed to register shared_product_images row:', err.message);
    }
  }

  return {
    ...uploadRes,
    deduplicated: false,
    image_url: finalUrl,
    contentHash,
    fileSize
  };
}

/**
 * Finds a reusable shared image for a product by normalized code first, then normalized name.
 */
async function findSharedImageForProduct({ code, name, excludeProjectId, queryOne }) {
  if (typeof queryOne !== 'function') return null;

  const codeKey = normalizeMatchKey(code);
  const nameKey = normalizeMatchKey(name);

  if (codeKey) {
    // 1. Check products table by normalized code
    const prodSql = excludeProjectId !== undefined && excludeProjectId !== null
      ? `SELECT image_url FROM products
         WHERE LOWER(TRIM(code)) = ? AND project_id != ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY updated_at DESC LIMIT 1`
      : `SELECT image_url FROM products
         WHERE LOWER(TRIM(code)) = ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY updated_at DESC LIMIT 1`;
    const prodParams = excludeProjectId !== undefined && excludeProjectId !== null ? [codeKey, excludeProjectId] : [codeKey];
    const prodMatch = await queryOne(prodSql, prodParams);
    if (prodMatch && prodMatch.image_url) {
      return { image_url: prodMatch.image_url, matchedBy: 'code' };
    }

    // 2. Check shared_product_images catalog by match_code
    try {
      const catalogMatch = await queryOne(
        `SELECT image_url FROM shared_product_images
         WHERE match_code = ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY id DESC LIMIT 1`,
        [codeKey]
      );
      if (catalogMatch && catalogMatch.image_url) {
        return { image_url: catalogMatch.image_url, matchedBy: 'code' };
      }
    } catch (_) {}
  }

  if (nameKey) {
    // 3. Check products table by normalized name
    const prodSql = excludeProjectId !== undefined && excludeProjectId !== null
      ? `SELECT image_url FROM products
         WHERE LOWER(TRIM(name)) = ? AND project_id != ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY updated_at DESC LIMIT 1`
      : `SELECT image_url FROM products
         WHERE LOWER(TRIM(name)) = ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY updated_at DESC LIMIT 1`;
    const prodParams = excludeProjectId !== undefined && excludeProjectId !== null ? [nameKey, excludeProjectId] : [nameKey];
    const prodMatch = await queryOne(prodSql, prodParams);
    if (prodMatch && prodMatch.image_url) {
      return { image_url: prodMatch.image_url, matchedBy: 'name' };
    }

    // 4. Check shared_product_images catalog by match_name
    try {
      const catalogMatch = await queryOne(
        `SELECT image_url FROM shared_product_images
         WHERE match_name = ? AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY id DESC LIMIT 1`,
        [nameKey]
      );
      if (catalogMatch && catalogMatch.image_url) {
        return { image_url: catalogMatch.image_url, matchedBy: 'name' };
      }
    } catch (_) {}
  }

  return null;
}

/**
 * Batch-resolves shared images for products with null/empty image_url (zero N+1 queries).
 * Mutates/enriches items with image_url, is_shared_image: true, shared_match_by: 'code'|'name'.
 */
async function resolveSharedImagesForProducts(products, { queryAll }) {
  if (!Array.isArray(products) || products.length === 0 || typeof queryAll !== 'function') {
    return products;
  }

  const missing = products.filter((p) => p && (!p.image_url || String(p.image_url).trim() === ''));
  if (missing.length === 0) return products;

  const codeKeys = Array.from(new Set(missing.map((p) => normalizeMatchKey(p.code)).filter(Boolean)));
  const nameKeys = Array.from(new Set(missing.map((p) => normalizeMatchKey(p.name)).filter(Boolean)));

  const codeToUrl = new Map();
  const nameToUrl = new Map();
  const CHUNK_SIZE = 250;

  // 1. Batch query by normalized code (shared_product_images + products)
  for (let i = 0; i < codeKeys.length; i += CHUNK_SIZE) {
    const chunk = codeKeys.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');

    try {
      const catalogRows = await queryAll(
        `SELECT match_code, image_url FROM shared_product_images
         WHERE match_code IN (${placeholders}) AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY id DESC`,
        chunk
      );
      for (const r of catalogRows) {
        const k = normalizeMatchKey(r.match_code);
        if (k && r.image_url && !codeToUrl.has(k)) {
          codeToUrl.set(k, r.image_url);
        }
      }
    } catch (_) {}

    const prodRows = await queryAll(
      `SELECT LOWER(TRIM(code)) as norm_code, image_url FROM products
       WHERE LOWER(TRIM(code)) IN (${placeholders}) AND image_url IS NOT NULL AND TRIM(image_url) != ''
       ORDER BY updated_at DESC`,
      chunk
    );
    for (const r of prodRows) {
      const k = normalizeMatchKey(r.norm_code);
      if (k && r.image_url && !codeToUrl.has(k)) {
        codeToUrl.set(k, r.image_url);
      }
    }
  }

  // 2. Batch query by normalized name for items not yet matched by code
  const remainingNameKeys = nameKeys.filter((nk) =>
    missing.some((p) => normalizeMatchKey(p.name) === nk && !codeToUrl.has(normalizeMatchKey(p.code)))
  );

  for (let i = 0; i < remainingNameKeys.length; i += CHUNK_SIZE) {
    const chunk = remainingNameKeys.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');

    try {
      const catalogRows = await queryAll(
        `SELECT match_name, image_url FROM shared_product_images
         WHERE match_name IN (${placeholders}) AND image_url IS NOT NULL AND TRIM(image_url) != ''
         ORDER BY id DESC`,
        chunk
      );
      for (const r of catalogRows) {
        const k = normalizeMatchKey(r.match_name);
        if (k && r.image_url && !nameToUrl.has(k)) {
          nameToUrl.set(k, r.image_url);
        }
      }
    } catch (_) {}

    const prodRows = await queryAll(
      `SELECT LOWER(TRIM(name)) as norm_name, image_url FROM products
       WHERE LOWER(TRIM(name)) IN (${placeholders}) AND image_url IS NOT NULL AND TRIM(image_url) != ''
       ORDER BY updated_at DESC`,
      chunk
    );
    for (const r of prodRows) {
      const k = normalizeMatchKey(r.norm_name);
      if (k && r.image_url && !nameToUrl.has(k)) {
        nameToUrl.set(k, r.image_url);
      }
    }
  }

  for (const p of missing) {
    const ck = normalizeMatchKey(p.code);
    const nk = normalizeMatchKey(p.name);
    if (ck && codeToUrl.has(ck)) {
      p.image_url = codeToUrl.get(ck);
      p.is_shared_image = true;
      p.shared_match_by = 'code';
    } else if (nk && nameToUrl.has(nk)) {
      p.image_url = nameToUrl.get(nk);
      p.is_shared_image = true;
      p.shared_match_by = 'name';
    }
  }

  return products;
}

/**
 * Deletes an image from Supabase Storage & shared_product_images ONLY if zero products reference it.
 */
async function deleteImageIfUnused(imageUrl, { queryOne, runSql, uploadsDir } = {}) {
  const cleanUrl = String(imageUrl || '').trim();
  if (!cleanUrl || typeof queryOne !== 'function') {
    return { deleted: false, refCount: 0 };
  }

  const row = await queryOne('SELECT COUNT(*) as cnt FROM products WHERE image_url = ?', [cleanUrl]);
  const refCount = row ? Number(row.cnt) : 0;
  if (refCount > 0) {
    return { deleted: false, refCount };
  }

  const filename = path.basename(cleanUrl);
  await deleteProductImage(filename);

  if (typeof runSql === 'function') {
    try {
      await runSql('DELETE FROM shared_product_images WHERE image_url = ? OR filename = ?', [cleanUrl, filename]);
    } catch (err) {
      console.warn('⚠️ Failed to delete shared_product_images row:', err.message);
    }
  }

  if (uploadsDir && filename) {
    try {
      const localPath = path.join(uploadsDir, filename);
      if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
    } catch (_) {}
  }

  return { deleted: true, refCount: 0, filename };
}

/**
 * Serves product image from local disk cache if present; otherwise fetches once from
 * Supabase Storage (public bucket `product-images`), caches to disk, and returns the local path + stat metadata.
 */
async function getCachedOrFetchImage(filename, uploadsDir) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName || safeName === '.' || safeName === '..') {
    return { found: false, filePath: null, cached: false, contentType: null, size: 0, mtimeMs: 0 };
  }

  const localPath = path.join(uploadsDir, safeName);
  const contentType = inferMimeType(safeName);

  // 1. Local disk cache hit (0-byte Supabase egress)
  if (fs.existsSync(localPath)) {
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(localPath);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch (_) {}
    return {
      found: true,
      filePath: localPath,
      cached: true,
      contentType,
      size,
      mtimeMs
    };
  }

  // 2. Fetch once from Supabase Storage (isolated try/catch blocks so a bad service key never blocks public bucket fetches)
  const cfg = loadDbConfig();
  if (!cfg.supabaseUrl) {
    return { found: false, filePath: null, buffer: null, cached: false, contentType: null, size: 0, mtimeMs: 0 };
  }

  const bucket = cfg.storageBucket || DEFAULT_STORAGE_BUCKET;
  const publicUrl = getPublicImageUrl(safeName, cfg);
  let buffer = null;

  // 2a. Public CDN URL first (uses Supabase Cached Egress & works even if SUPABASE_SERVICE_KEY is missing/invalid)
  try {
    const res = await fetch(publicUrl);
    if (res.ok) {
      const arrBuf = await res.arrayBuffer();
      if (arrBuf && arrBuf.byteLength > 0) {
        buffer = Buffer.from(arrBuf);
      }
    }
  } catch (pubErr) {
    console.warn(`⚠️ Public Storage fetch failed for "${safeName}":`, pubErr.message);
  }

  // 2b. Authenticated SDK fallback (for private buckets)
  if (!buffer) {
    try {
      const client = getSupabaseClient(cfg);
      if (client) {
        const { data, error } = await client.storage.from(bucket).download(safeName);
        if (!error && data) {
          const arrBuf = await data.arrayBuffer();
          if (arrBuf && arrBuf.byteLength > 0) {
            buffer = Buffer.from(arrBuf);
          }
        }
      }
    } catch (sdkErr) {
      console.warn(`⚠️ SDK Storage fetch failed for "${safeName}":`, sdkErr.message);
    }
  }

  if (!buffer || buffer.length === 0) {
    return { found: false, filePath: null, buffer: null, cached: false, contentType: null, size: 0, mtimeMs: 0 };
  }

  // 3. Persist to local disk cache atomically
  let size = buffer.length;
  let mtimeMs = Date.now();
  let writtenToDisk = false;
  try {
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const tmpPath = `${localPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    try {
      fs.renameSync(tmpPath, localPath);
    } catch (_) {
      fs.writeFileSync(localPath, buffer);
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (__) {}
    }
    if (fs.existsSync(localPath)) {
      writtenToDisk = true;
      try {
        const st = fs.statSync(localPath);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch (_) {}
    }
  } catch (err) {
    console.warn(`⚠️ Could not write image cache "${localPath}":`, err.message);
  }

  return {
    found: true,
    filePath: writtenToDisk ? localPath : null,
    buffer,
    cached: false,
    contentType,
    size,
    mtimeMs
  };
}

async function deleteProductImage(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName) return { ok: false };
  const cfg = loadDbConfig();
  if (cfg.mode !== 'online') return { ok: true, deletedFromCloud: false };
  const client = getSupabaseClient(cfg);
  if (!client) return { ok: true, deletedFromCloud: false };
  const bucket = cfg.storageBucket || DEFAULT_STORAGE_BUCKET;
  const { error } = await client.storage.from(bucket).remove([safeName]);
  if (error) {
    console.warn(`⚠️ Failed to delete "${safeName}" from Supabase Storage:`, error.message);
    return { ok: false, error: error.message };
  }
  return { ok: true, deletedFromCloud: true };
}

module.exports = {
  uploadProductImage,
  uploadOrReuseProductImage,
  findSharedImageForProduct,
  resolveSharedImagesForProducts,
  deleteImageIfUnused,
  getCachedOrFetchImage,
  getStorageStatus,
  getPublicImageUrl,
  deleteProductImage,
  normalizeMatchKey,
  computeBufferSha256
};
