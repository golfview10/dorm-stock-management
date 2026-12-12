const { app, BrowserWindow, Menu, dialog, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

let mainWindow = null;
let serverModule = null;
let serverInfo = null;
let remoteAppUrl = null;
let isShuttingDown = false;

function getConfiguredRemoteUrl() {
  const envUrl = (process.env.REMOTE_APP_URL || '').trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  try {
    const { loadDbConfig, getConfigPath } = require('../database/config');
    const cfg = loadDbConfig();
    if (cfg && typeof cfg.remoteAppUrl === 'string' && /^https?:\/\//i.test(cfg.remoteAppUrl.trim())) {
      return cfg.remoteAppUrl.trim().replace(/\/+$/, '');
    }
    const cfgPath = typeof getConfigPath === 'function' ? getConfigPath() : null;
    if (cfgPath && fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (raw && typeof raw.remoteAppUrl === 'string' && /^https?:\/\//i.test(raw.remoteAppUrl.trim())) {
        return raw.remoteAppUrl.trim().replace(/\/+$/, '');
      }
    }
  } catch (_) {}
  return null;
}

// Ensure single instance — prevent duplicate server instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

const SUPABASE_DASHBOARD_URL = 'https://supabase.com/dashboard/project/vecnpycihwetjetmkaab';

/**
 * Copy seed database and product images on first launch in production,
 * and safely sync missing seed images when upgrading an existing installation
 * or running in Online mode (so all 1,311 base product images load locally with zero egress).
 * Existing user data (quantities, logs, custom images) is NEVER overwritten.
 */
async function ensureSeedData(dataDir) {
  const dbDir = path.join(dataDir, 'database');
  const dbFile = path.join(dbDir, 'stock.db');
  const uploadsDir = path.join(dataDir, 'uploads', 'products');

  fs.mkdirSync(dbDir, { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const seedRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'seed')
    : path.join(__dirname, '..', 'build', 'seed');

  const seedDb = path.join(seedRoot, 'stock.db');
  const seedUploads = path.join(seedRoot, 'uploads', 'products');

  const isFirstInstall = !fs.existsSync(dbFile);

  // Seed DB on first run (when stock.db does not exist yet — also keeps Local fallback ready)
  if (isFirstInstall && fs.existsSync(seedDb)) {
    fs.copyFileSync(seedDb, dbFile);
  }

  // Always ensure seed product images are copied to local cache (handles fresh install, upgrades, and Online mode zero-egress cache)
  const syncMarker = path.join(uploadsDir, '.seed-images-v2');
  if (fs.existsSync(seedUploads) && !fs.existsSync(syncMarker)) {
    const files = fs.readdirSync(seedUploads);
    for (const file of files) {
      const src = path.join(seedUploads, file);
      const dst = path.join(uploadsDir, file);
      if (!fs.existsSync(dst) && fs.statSync(src).isFile()) {
        fs.copyFileSync(src, dst);
      }
    }

    // If upgrading an existing Local DB, fill in missing image_url values from seedDb without touching other data
    if (!isFirstInstall && fs.existsSync(dbFile) && fs.existsSync(seedDb)) {
      try {
        const initSqlJs = require('sql.js');
        const wasmBinary = fs.readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'));
        const SQL = await initSqlJs({ wasmBinary });
        const userDb = new SQL.Database(fs.readFileSync(dbFile));
        const sDb = new SQL.Database(fs.readFileSync(seedDb));

        const stmt = sDb.prepare("SELECT code, image_url FROM products WHERE image_url IS NOT NULL AND TRIM(image_url) != ''");
        let updated = 0;
        userDb.run('BEGIN TRANSACTION');
        while (stmt.step()) {
          const row = stmt.getAsObject();
          userDb.run(
            "UPDATE products SET image_url = ? WHERE code = ? AND (image_url IS NULL OR TRIM(image_url) = '')",
            [row.image_url, row.code]
          );
          updated += userDb.getRowsModified();
        }
        userDb.run('COMMIT');
        stmt.free();
        sDb.close();

        if (updated > 0) {
          fs.writeFileSync(dbFile, Buffer.from(userDb.export()));
        }
        userDb.close();
      } catch (err) {
        console.error('Failed to sync seed image_url on upgrade:', err);
      }
    }

    fs.writeFileSync(syncMarker, new Date().toISOString(), 'utf8');
  }
}

function getLanAddresses(port) {
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

function buildMenu(dataDir) {
  const template = [
    {
      label: 'ไฟล์',
      submenu: [
        {
          label: 'พิมพ์หน้านี้',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.print({ silent: false, printBackground: true });
            }
          }
        },
        { type: 'separator' },
        {
          label: 'การเชื่อมต่อฐานข้อมูล (Local / Online)...',
          click: () => {
            const baseUrl = remoteAppUrl || (serverInfo ? serverInfo.url : null);
            if (mainWindow && !mainWindow.isDestroyed() && baseUrl) {
              mainWindow.loadURL(`${baseUrl}/db-settings.html`).catch(() => {});
              mainWindow.focus();
            }
          }
        },
        {
          label: 'สำรองฐานข้อมูล (Backup)...',
          click: async () => {
            try {
              const { getDbMode, getDbPath, saveDb } = require('../database/db');
              if (getDbMode() === 'online') {
                const { response } = await dialog.showMessageBox(mainWindow, {
                  type: 'info',
                  title: 'ฐานข้อมูลออนไลน์ (Supabase)',
                  message: 'ขณะนี้ระบบเชื่อมต่ออยู่กับฐานข้อมูลออนไลน์ (Supabase)',
                  detail: 'ข้อมูลถูกจัดเก็บและสำรองบน Supabase Cloud โดยอัตโนมัติ คุณสามารถจัดการ Backup หรือ Export เพิ่มเติมได้ที่หน้า Supabase Dashboard',
                  buttons: ['เปิดหน้า Supabase Dashboard', 'ปิด'],
                  defaultId: 1
                });
                if (response === 0) {
                  shell.openExternal(SUPABASE_DASHBOARD_URL);
                }
                return;
              }
              saveDb();
              const activeDb = getDbPath();
              const dateStamp = new Date().toISOString().slice(0, 10);
              const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
                title: 'สำรองฐานข้อมูลคลังสินค้า',
                defaultPath: `stock-backup-${dateStamp}.db`,
                filters: [{ name: 'SQLite Database', extensions: ['db'] }]
              });
              if (!canceled && filePath) {
                fs.copyFileSync(activeDb, filePath);
                dialog.showMessageBox(mainWindow, {
                  type: 'info',
                  title: 'สำรองข้อมูลสำเร็จ',
                  message: 'สำรองไฟล์ฐานข้อมูลเรียบร้อยแล้ว',
                  detail: filePath
                });
              }
            } catch (err) {
              dialog.showErrorBox('สำรองข้อมูลไม่สำเร็จ', err.message);
            }
          }
        },
        {
          label: 'เปิดโฟลเดอร์เก็บข้อมูล',
          click: () => {
            shell.openPath(dataDir);
          }
        },
        { type: 'separator' },
        {
          label: 'ออกจากโปรแกรม (ปิดเซิร์ฟเวอร์)',
          accelerator: 'Alt+F4',
          click: () => {
            app.quit();
          }
        }
      ]
    },
    {
      label: 'แก้ไข',
      submenu: [
        { label: 'เลิกทำ', role: 'undo' },
        { label: 'ทำซ้ำ', role: 'redo' },
        { type: 'separator' },
        { label: 'ตัด', role: 'cut' },
        { label: 'คัดลอก', role: 'copy' },
        { label: 'วาง', role: 'paste' },
        { label: 'เลือกทั้งหมด', role: 'selectAll' }
      ]
    },
    {
      label: 'มุมมอง',
      submenu: [
        {
          label: 'โหลดหน้าใหม่',
          accelerator: 'F5',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.reload();
            }
          }
        },
        { type: 'separator' },
        { label: 'ขนาดปกติ', role: 'resetZoom' },
        { label: 'ขยายเข้า', role: 'zoomIn' },
        { label: 'ย่อออก', role: 'zoomOut' },
        { type: 'separator' },
        { label: 'เต็มหน้าจอ', role: 'togglefullscreen' }
      ]
    },
    {
      label: 'เครือข่าย (LAN)',
      submenu: [
        {
          label: 'ดูที่อยู่สำหรับเข้าจากเครื่องอื่น (LAN)',
          click: async () => {
            const port = serverInfo ? serverInfo.port : 3000;
            const lanUrls = getLanAddresses(port);
            const localUrl = `http://localhost:${port}`;
            const detail = lanUrls.length > 0
              ? `เครื่องนี้: ${localUrl}\n\nเครื่องอื่นในวง LAN เดียวกัน:\n${lanUrls.join('\n')}\n\n* เซิร์ฟเวอร์จะทำงานเฉพาะขณะที่เปิดโปรแกรมนี้อยู่เท่านั้น`
              : `เครื่องนี้: ${localUrl}\n\n(ไม่พบการเชื่อมต่อเครือข่าย LAN ในขณะนี้)`;

            const { response } = await dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'ที่อยู่เครือข่ายของระบบคลังสินค้า',
              message: `เซิร์ฟเวอร์กำลังทำงานอยู่ที่พอร์ต ${port}`,
              detail,
              buttons: lanUrls.length > 0 ? ['คัดลอกลิงก์ LAN', 'ปิด'] : ['ปิด'],
              defaultId: 0
            });

            if (lanUrls.length > 0 && response === 0) {
              clipboard.writeText(lanUrls[0]);
            }
          }
        },
        {
          label: 'เปิดในเบราว์เซอร์ภายนอก',
          click: () => {
            if (serverInfo) {
              shell.openExternal(`http://localhost:${serverInfo.port}`);
            }
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function shutdownServerAndExit(exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  try {
    if (serverModule && typeof serverModule.stopServer === 'function') {
      await serverModule.stopServer();
    }
  } catch (err) {
    console.error('Error during server shutdown:', err);
  } finally {
    app.exit(exitCode);
  }
}

async function startServerWithRecovery() {
  const { loadDbConfig, saveDbConfig } = require('../database/config');
  const { closeDb } = require('../database/db');

  while (true) {
    try {
      return await serverModule.startServer({
        port: parseInt(process.env.PORT, 10) || 3000,
        host: '0.0.0.0',
        allowFallbackPort: true
      });
    } catch (err) {
      const cfg = loadDbConfig();
      if (cfg.mode !== 'online') {
        throw err;
      }

      console.error('Online DB startup connection failed:', err);
      while (true) {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          title: 'ไม่สามารถเชื่อมต่อฐานข้อมูลออนไลน์ (Supabase)',
          message: 'ไม่สามารถเชื่อมต่อฐานข้อมูลออนไลน์ (Supabase) ได้ในขณะนี้',
          detail:
            'สาเหตุที่พบบ่อย:\n' +
            '• เครื่องคอมพิวเตอร์ไม่ได้เชื่อมต่ออินเทอร์เน็ต\n' +
            '• โปรเจกต์ Supabase อยู่ในสถานะหยุดชั่วคราว (Paused)\n' +
            '• ค่า Pooler Connection String หรือรหัสผ่านไม่ถูกต้อง\n\n' +
            `รายละเอียดข้อผิดพลาด:\n${err.message}`,
          buttons: [
            'ลองเชื่อมต่อใหม่',
            'สลับไปโหมดออฟไลน์ (Local)',
            'เปิดหน้า Supabase Dashboard',
            'ปิดโปรแกรม'
          ],
          defaultId: 0,
          cancelId: 3
        });

        if (response === 0) {
          // Retry Online connection
          try { await closeDb(); } catch (_) {}
          break;
        } else if (response === 1) {
          // Switch to Local SQLite mode and retry
          try {
            saveDbConfig({ mode: 'local' });
            process.env.DB_MODE = 'local';
            await closeDb();
          } catch (switchErr) {
            console.error('Failed to switch to local mode:', switchErr);
          }
          break;
        } else if (response === 2) {
          // Open Supabase Dashboard and keep dialog available
          shell.openExternal(SUPABASE_DASHBOARD_URL);
          continue;
        } else {
          // Close application
          await shutdownServerAndExit(1);
          return null;
        }
      }
    }
  }
}

async function createApp() {
  try {
    // Configure writable persistent data directory
    let dataDir = process.env.STOCK_DATA_DIR;
    if (!dataDir) {
      if (app.isPackaged) {
        dataDir = app.getPath('userData');
        process.env.STOCK_DATA_DIR = dataDir;
      } else {
        dataDir = path.join(__dirname, '..');
      }
    }
    // Always ensure seed product images are synced to local cache (uploads/products)
    // so all 1,311 base product images load locally with zero Supabase egress in Online mode
    await ensureSeedData(dataDir);

    // Optional REMOTE_APP_URL / remoteAppUrl mode: load Online Host directly without starting local server
    remoteAppUrl = getConfiguredRemoteUrl();
    let startUrl;
    if (remoteAppUrl) {
      startUrl = remoteAppUrl;
    } else {
      // Start local Express server only when app is opened (with Online DB recovery dialog)
      serverModule = require('../server');
      serverInfo = await startServerWithRecovery();
      if (!serverInfo) return;
      startUrl = serverInfo.url;
    }

    buildMenu(dataDir);

    const iconPath = path.join(__dirname, '..', 'build', 'icon.png');
    mainWindow = new BrowserWindow({
      width: 1360,
      height: 860,
      minWidth: 1024,
      minHeight: 680,
      title: 'จัดการสต๊อกหอพัก — ระบบจัดการคลังสินค้า',
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      show: false,
      backgroundColor: '#0f172a',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true
      }
    });

    const showMainWindow = () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return;
      mainWindow.maximize();
      mainWindow.show();
    };

    mainWindow.once('ready-to-show', showMainWindow);
    mainWindow.webContents.once('did-finish-load', showMainWindow);

    // Open external http/https links in default browser; keep app origin inside window
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      const isLocal = serverInfo && (
        url.startsWith(`http://127.0.0.1:${serverInfo.port}`) ||
        url.startsWith(`http://localhost:${serverInfo.port}`)
      );
      const isRemote = remoteAppUrl && url.startsWith(remoteAppUrl);
      if (isLocal || isRemote) {
        return { action: 'allow' };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });

    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    try {
      await mainWindow.loadURL(startUrl);
    } catch (loadErr) {
      // Ignore ERR_ABORTED (-3) caused by immediate client-side redirect (e.g. / -> /login.html)
      if (loadErr && loadErr.code !== 'ERR_ABORTED' && loadErr.errno !== -3) {
        throw loadErr;
      }
    }
  } catch (err) {
    console.error('Failed to start application:', err);
    dialog.showErrorBox(
      'ไม่สามารถเริ่มระบบคลังสินค้าได้',
      `เกิดข้อผิดพลาดขณะเปิดเซิร์ฟเวอร์:\n${err.message}`
    );
    await shutdownServerAndExit(1);
  }
}

app.whenReady().then(createApp);

// Close server immediately when all windows are closed
app.on('window-all-closed', () => {
  shutdownServerAndExit(0);
});

// Ensure clean server & DB shutdown on quit (Alt+F4, menu quit, OS shutdown)
app.on('before-quit', (event) => {
  if (!isShuttingDown) {
    event.preventDefault();
    shutdownServerAndExit(0);
  }
});

process.on('SIGINT', () => shutdownServerAndExit(0));
process.on('SIGTERM', () => shutdownServerAndExit(0));
