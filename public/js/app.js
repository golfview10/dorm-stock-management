/**
 * Stock Management System — Shared JavaScript
 * Toast notifications, sidebar toggle, utility functions
 */

// ============================================
// Theme: Light (Modern Minimal Blue & White Default) / Dark Mode
// ============================================
function syncThemeColorMeta(isLight) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', isLight ? '#2563eb' : '#09090b');
  }
}

function initTheme() {
  const saved = localStorage.getItem('stock_theme') || localStorage.getItem('theme');
  if (saved === 'dark') {
    document.documentElement.removeAttribute('data-theme');
    syncThemeColorMeta(false);
  } else {
    document.documentElement.setAttribute('data-theme', 'light');
    syncThemeColorMeta(true);
  }
}

function toggleTheme() {
  const html = document.documentElement;
  // Add transition class for smooth switching
  html.classList.add('theme-transition');

  const isCurrentlyLight = html.getAttribute('data-theme') === 'light';
  if (isCurrentlyLight) {
    html.removeAttribute('data-theme');
    localStorage.setItem('stock_theme', 'dark');
    localStorage.setItem('theme', 'dark');
    syncThemeColorMeta(false);
  } else {
    html.setAttribute('data-theme', 'light');
    localStorage.setItem('stock_theme', 'light');
    localStorage.setItem('theme', 'light');
    syncThemeColorMeta(true);
  }

  // Update all toggle button icons/text on the page
  updateThemeButtons();

  // Remove transition class after animation completes
  setTimeout(() => html.classList.remove('theme-transition'), 350);
}

const SVG_MOON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
const SVG_SUN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>';

function updateThemeButtons() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  // Sidebar toggle button
  document.querySelectorAll('.theme-toggle-btn').forEach(btn => {
    btn.innerHTML = isLight
      ? `<span class="theme-icon">${SVG_MOON}</span><span>โหมดมืด</span>`
      : `<span class="theme-icon">${SVG_SUN}</span><span>โหมดสว่าง</span>`;
  });
  // Corner & sidebar compact theme toggle buttons
  document.querySelectorAll('.theme-toggle-corner, .btn-sidebar-theme-icon').forEach(btn => {
    btn.innerHTML = isLight ? SVG_MOON : SVG_SUN;
    btn.title = isLight ? 'สลับเป็นโหมดมืด' : 'สลับเป็นโหมดสว่าง';
    btn.setAttribute('aria-label', btn.title);
  });
}

// Apply theme immediately to prevent flash
initTheme();

// ============================================
// Sidebar Toggle (Mobile)
// ============================================
function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebarOverlay');
  sidebar.classList.toggle('open');
  overlay.classList.toggle('show');
}

// Close sidebar when clicking outside on mobile
document.addEventListener('click', (e) => {
  const sidebar = document.getElementById('sidebar');
  const toggle = document.getElementById('mobileToggle');
  if (sidebar && sidebar.classList.contains('open') && 
      !sidebar.contains(e.target) && !toggle.contains(e.target)) {
    sidebar.classList.remove('open');
    document.getElementById('sidebarOverlay').classList.remove('show');
  }
});

// ============================================
// Toast Notifications
// ============================================
function showToast(message, type = 'info', duration = 4000) {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const icons = {
    success: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>',
    error: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>',
    warning: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>',
    info: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>'
  };

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span class="toast-icon">${icons[type] || icons.info}</span>
    <span class="toast-message">${message}</span>
    <button class="toast-close" onclick="this.parentElement.remove()">&times;</button>
  `;

  container.appendChild(toast);

  // Auto remove
  setTimeout(() => {
    if (toast.parentElement) {
      toast.style.animation = 'fadeIn 0.3s ease-out reverse';
      setTimeout(() => toast.remove(), 300);
    }
  }, duration);
}

// ============================================
// Format helpers
// ============================================
function formatNumber(num) {
  return (num || 0).toLocaleString('th-TH');
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleDateString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function formatDateTime(dateStr) {
  if (!dateStr) return '-';
  return new Date(dateStr).toLocaleString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

// ============================================
// Keyboard shortcuts: Ctrl+/ or F2 to focus scanner, Esc to close modals
// ============================================
document.addEventListener('keydown', (e) => {
  // Ctrl + / or F2 to focus scanner
  if ((e.ctrlKey && e.key === '/') || e.key === 'F2') {
    e.preventDefault();
    const scanner = document.getElementById('scannerInput') || document.getElementById('barcodeInput');
    if (scanner) {
      scanner.focus();
      scanner.select();
    }
  }
  // Escape to close any open modal overlay
  if (e.key === 'Escape') {
    const openModals = document.querySelectorAll('.modal-overlay:not(.hidden)');
    if (openModals.length > 0) {
      openModals[openModals.length - 1].classList.add('hidden');
    }
  }
});

// Close modal when clicking on backdrop outside .modal dialog
document.addEventListener('click', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('modal-overlay')) {
    e.target.classList.add('hidden');
  }
});

// ============================================
// Audio Feedback (Beep)
// ============================================
function playBeep(type = 'success') {
  try {
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    
    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    
    if (type === 'success') {
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(800, audioCtx.currentTime);
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.1);
    } else if (type === 'error') {
      oscillator.type = 'square';
      oscillator.frequency.setValueAtTime(300, audioCtx.currentTime);
      oscillator.frequency.exponentialRampToValueAtTime(100, audioCtx.currentTime + 0.3);
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.3);
    }
  } catch (err) {
    console.error('Audio beep failed:', err);
  }
}

// ============================================
// Auth & Token Management
// ============================================
function getToken() {
  return localStorage.getItem('stock_token');
}

function getUser() {
  const userStr = localStorage.getItem('stock_user');
  return userStr ? JSON.parse(userStr) : null;
}

function setAuth(token, user, extra = {}) {
  localStorage.setItem('stock_token', token);
  localStorage.setItem('stock_user', JSON.stringify(user));
  if (Array.isArray(extra.allowed_projects)) {
    setAllowedProjects(extra.allowed_projects);
  }
  if (extra.default_project_id !== undefined && extra.default_project_id !== null) {
    setActiveProjectId(extra.default_project_id);
  } else if (Array.isArray(extra.allowed_projects) && extra.allowed_projects.length > 0 && !localStorage.getItem('stock_active_project_id')) {
    setActiveProjectId(extra.allowed_projects[0].id);
  }
  if (extra.technician !== undefined) {
    if (extra.technician) {
      localStorage.setItem('stock_technician', JSON.stringify(extra.technician));
    } else {
      localStorage.removeItem('stock_technician');
    }
  }
}

function getAllowedProjects() {
  try {
    const raw = localStorage.getItem('stock_allowed_projects');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function setAllowedProjects(list) {
  if (Array.isArray(list)) {
    localStorage.setItem('stock_allowed_projects', JSON.stringify(list));
  }
}

function getActiveProjectId() {
  const saved = localStorage.getItem('stock_active_project_id');
  const allowed = getAllowedProjects();
  if (saved) {
    const num = parseInt(saved, 10);
    if (!Number.isNaN(num) && num > 0) {
      if (allowed.length === 0 || allowed.some(p => Number(p.id) === num)) {
        return num;
      }
    }
  }
  if (allowed.length > 0) {
    const def = allowed.find(p => p.is_default) || allowed[0];
    return Number(def.id);
  }
  const u = getUser();
  if (u && u.role === 'admin') return 1;
  return null;
}

function getActiveProject() {
  const allowed = getAllowedProjects();
  const id = getActiveProjectId();
  if (!id || allowed.length === 0) return null;
  return allowed.find(p => Number(p.id) === Number(id)) || allowed[0] || null;
}

function setActiveProjectId(id) {
  if (id === null || id === undefined || id === '') {
    localStorage.removeItem('stock_active_project_id');
  } else {
    localStorage.setItem('stock_active_project_id', String(id));
  }
}

function getTechnicianInfo() {
  try {
    const raw = localStorage.getItem('stock_technician');
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function logout() {
  localStorage.removeItem('stock_token');
  localStorage.removeItem('stock_user');
  localStorage.removeItem('stock_allowed_projects');
  localStorage.removeItem('stock_active_project_id');
  localStorage.removeItem('stock_technician');
  try {
    document.documentElement.style.visibility = 'hidden';
  } catch (_) {}
  window.location.replace('/login.html');
}

function closeLogoutConfirmModal() {
  const overlay = document.getElementById('logoutConfirmModalOverlay');
  if (overlay) overlay.classList.add('hidden');
}

function confirmLogout() {
  let overlay = document.getElementById('logoutConfirmModalOverlay');
  const user = getUser();
  const displayName = user ? (user.name || user.username || '') : '';

  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'logoutConfirmModalOverlay';
    overlay.className = 'modal-overlay hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'logoutConfirmTitle');
    overlay.innerHTML = `
      <div class="modal" style="max-width: 400px;">
        <div class="modal-header">
          <h3 class="modal-title" id="logoutConfirmTitle" style="display: flex; align-items: center; gap: 0.55rem;">
            <span style="display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 8px; background: var(--accent-danger-light); color: var(--text-danger); border: 1px solid var(--accent-danger-border); flex-shrink: 0;">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                <polyline points="16 17 21 12 16 7"></polyline>
                <line x1="21" y1="12" x2="9" y2="12"></line>
              </svg>
            </span>
            <span>ยืนยันการออกจากระบบ</span>
          </h3>
          <button type="button" class="modal-close" onclick="closeLogoutConfirmModal()" aria-label="ปิด">&times;</button>
        </div>
        <div class="modal-body">
          <p id="logoutConfirmMessage" style="margin: 0; font-size: 0.92rem; line-height: 1.6; color: var(--text-secondary);"></p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" id="btnCancelLogout" onclick="closeLogoutConfirmModal()">ยกเลิก</button>
          <button type="button" class="btn btn-danger" id="btnConfirmLogout" onclick="logout()">ออกจากระบบ</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
  }

  const msgEl = overlay.querySelector('#logoutConfirmMessage');
  if (msgEl) {
    msgEl.innerHTML = displayName
      ? `คุณต้องการออกจากระบบจากบัญชี <strong style="color: var(--text-primary);">${escapeHtml(displayName)}</strong> ใช่หรือไม่?`
      : 'คุณต้องการออกจากระบบใช่หรือไม่?';
  }

  overlay.classList.remove('hidden');
  const cancelBtn = overlay.querySelector('#btnCancelLogout');
  if (cancelBtn) setTimeout(() => cancelBtn.focus(), 30);
}

window.confirmLogout = confirmLogout;
window.closeLogoutConfirmModal = closeLogoutConfirmModal;

window.getAllowedProjects = getAllowedProjects;
window.setAllowedProjects = setAllowedProjects;
window.getActiveProjectId = getActiveProjectId;
window.getActiveProject = getActiveProject;
window.setActiveProjectId = setActiveProjectId;
window.getTechnicianInfo = getTechnicianInfo;

// Ensure login page is skipped from auth checks
const isLoginPage = window.location.pathname.includes('/login.html');
const isSetupPage = window.location.pathname.includes('/setup.html');
const isMyWithdrawalsPage = window.location.pathname.includes('/my-withdrawals.html');
const isHousekeepingPage = window.location.pathname.includes('/housekeeping.html');
const token = getToken();
const currentUser = getUser();

function enforceAuthGuard() {
  const liveToken = getToken();
  const liveUser = getUser();

  if (!isLoginPage && !liveToken) {
    try { document.documentElement.style.visibility = 'hidden'; } catch (_) {}
    window.location.replace('/login.html');
    return false;
  }

  const setupIncomplete = liveUser && (liveUser.is_setup_complete === 0 || liveUser.is_setup_complete === false);
  if (setupIncomplete && !isSetupPage && !isLoginPage) {
    try { document.documentElement.style.visibility = 'hidden'; } catch (_) {}
    window.location.replace('/setup.html');
    return false;
  }

  if (isSetupPage && liveUser && !setupIncomplete) {
    const dest = liveUser.role === 'technician'
      ? '/my-withdrawals.html'
      : (liveUser.role === 'housekeeper' ? '/housekeeping.html' : '/');
    window.location.replace(dest);
    return false;
  }

  // Role routing guard: technicians can only access login, setup, or my-withdrawals
  if (liveUser && liveUser.role === 'technician' && !isLoginPage && !isSetupPage && !isMyWithdrawalsPage) {
    try { document.documentElement.style.visibility = 'hidden'; } catch (_) {}
    window.location.replace('/my-withdrawals.html');
    return false;
  }

  // Role routing guard: housekeepers can only access login, setup, or housekeeping
  if (liveUser && liveUser.role === 'housekeeper' && !isLoginPage && !isSetupPage && !isHousekeepingPage) {
    try { document.documentElement.style.visibility = 'hidden'; } catch (_) {}
    window.location.replace('/housekeeping.html');
    return false;
  }

  return true;
}

enforceAuthGuard();

// Prevent browser Back/Forward cache (bfcache) and multi-tab stale sessions after logout
window.addEventListener('pageshow', (event) => {
  if (!enforceAuthGuard()) return;
  if (event.persisted && !isLoginPage && !getToken()) {
    try { document.documentElement.style.visibility = 'hidden'; } catch (_) {}
    window.location.replace('/login.html');
  }
});
window.addEventListener('popstate', enforceAuthGuard);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) enforceAuthGuard();
});
window.addEventListener('storage', (e) => {
  if (!e.key || e.key === 'stock_token' || e.key === 'stock_user') {
    enforceAuthGuard();
  }
});

// Override fetch to always include Authorization + X-Project-Id headers and smart 401/403 handling
const originalFetch = window.fetch;
window.fetch = async function(...args) {
  let [resource, config] = args;
  
  if (!config) {
    config = {};
  }
  
  if (!config.headers) {
    config.headers = {};
  }
  
  const authToken = getToken();
  const urlStr = typeof resource === 'string' ? resource : (resource && resource.url ? resource.url : '');
  const isApiCall = urlStr.startsWith('/api/') || urlStr.includes('/api/');
  const activeProjId = getActiveProjectId();

  if (config.headers instanceof Headers) {
    if (authToken && !config.headers.has('Authorization')) {
      config.headers.set('Authorization', `Bearer ${authToken}`);
    }
    if (isApiCall && activeProjId && !config.headers.has('X-Project-Id')) {
      config.headers.set('X-Project-Id', String(activeProjId));
    }
  } else {
    if (authToken && !config.headers['Authorization'] && !config.headers['authorization']) {
      config.headers['Authorization'] = `Bearer ${authToken}`;
    }
    if (isApiCall && activeProjId && !config.headers['X-Project-Id'] && !config.headers['x-project-id']) {
      config.headers['X-Project-Id'] = String(activeProjId);
    }
  }
  
  try {
    const response = await originalFetch(resource, config);
    if (!isLoginPage) {
      if (response.status === 401) {
        logout();
      } else if (response.status === 403) {
        try {
          const cloned = response.clone();
          const body = await cloned.json();
          if (body && body.code === 'TOKEN_INVALID') {
            logout();
          } else if (body && body.error && ['PROJECT_FORBIDDEN', 'ADMIN_ONLY', 'NO_PROJECT_ASSIGNED', 'TECHNICIAN_ONLY', 'TECH_ROLE_REQUIRED'].includes(body.code)) {
            showToast(body.error, 'warning');
          }
        } catch (_) {
          // Non-JSON 403 response — do not force logout
        }
      }
    }
    return response;
  } catch (err) {
    throw err;
  }
};

// ============================================
// Active Project Badge Helper
// ============================================
function injectActiveProjectBadge(containerSelector) {
  const proj = getActiveProject();
  if (!proj) return null;

  let container = containerSelector ? document.querySelector(containerSelector) : null;
  if (!container) {
    container = document.querySelector('.page-header');
  }
  if (!container) return null;

  let badge = container.querySelector('.active-project-badge');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'active-project-badge';
    container.appendChild(badge);
  }
  badge.innerHTML = `
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
    </svg>
    <span class="apb-code">${escapeHtml(proj.code || '')}</span>
    <span class="apb-name">${escapeHtml(proj.name || '')}</span>
  `;
  badge.title = `โครงการที่กำลังใช้งาน: ${proj.code} — ${proj.name}`;
  return badge;
}
window.injectActiveProjectBadge = injectActiveProjectBadge;

// ============================================
// Client-side WebP Image Compression Helper
// ============================================
async function compressImageBeforeUpload(file, maxDim = 800, quality = 0.82) {
  if (!file || !(file instanceof Blob)) return file;
  const type = (file.type || '').toLowerCase();
  if (!type.startsWith('image/') || type === 'image/svg+xml' || type === 'image/gif') {
    return file;
  }

  try {
    const imgUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = imgUrl;
    });
    URL.revokeObjectURL(imgUrl);

    let { width, height } = img;
    if (!width || !height) return file;

    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
    if (!blob || blob.type !== 'image/webp') return file;
    if (blob.size >= file.size && width === img.width && height === img.height) {
      return file;
    }

    const baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}.webp`, { type: 'image/webp', lastModified: Date.now() });
  } catch (err) {
    return file;
  }
}
window.compressImageBeforeUpload = compressImageBeforeUpload;

// ============================================
// Real-Time SSE Event Bus Helper
// ============================================
function connectRealtimeEvents(onEvent) {
  if (typeof window.EventSource === 'undefined') {
    return () => {};
  }

  let es = null;
  let closed = false;
  let reconnectTimer = null;
  let debounceTimer = null;
  let pendingEvent = null;
  let backoffMs = 2000;

  function open() {
    if (closed) return;
    const authToken = getToken();
    if (!authToken) return;

    const projId = getActiveProjectId();
    const qs = new URLSearchParams({ token: authToken });
    if (projId) qs.set('project_id', String(projId));

    try {
      es = new EventSource(`/api/events?${qs.toString()}`);
      es.onopen = () => {
        backoffMs = 2000;
      };
      es.onmessage = (msg) => {
        if (!msg.data) return;
        try {
          const ev = JSON.parse(msg.data);
          pendingEvent = ev;
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => {
            if (typeof onEvent === 'function' && pendingEvent) {
              try { onEvent(pendingEvent); } catch (_) {}
            }
            pendingEvent = null;
          }, 250);
        } catch (_) {}
      };
      es.onerror = () => {
        if (es) {
          es.close();
          es = null;
        }
        if (!closed) {
          reconnectTimer = setTimeout(open, backoffMs);
          backoffMs = Math.min(backoffMs * 2, 30000);
        }
      };
    } catch (_) {}
  }

  open();

  return function disconnect() {
    closed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (es) {
      es.close();
      es = null;
    }
  };
}
window.connectRealtimeEvents = connectRealtimeEvents;

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Inject floating theme toggle only on standalone pages without a sidebar (login/setup)
document.addEventListener('DOMContentLoaded', () => {
  const hasSidebar = Boolean(document.querySelector('.sidebar'));
  if (!hasSidebar && !document.querySelector('.theme-toggle-corner')) {
    const btn = document.createElement('button');
    btn.className = 'theme-toggle-corner';
    btn.onclick = toggleTheme;
    btn.title = 'สลับธีม';
    document.body.appendChild(btn);
  }
  updateThemeButtons();
});

// Global dropdown close handler (.action-dropdown)
document.addEventListener('click', (e) => {
  document.querySelectorAll('.action-dropdown.open').forEach((dd) => {
    if (!dd.contains(e.target)) {
      dd.classList.remove('open');
      const trigger = dd.querySelector('[aria-expanded]');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.action-dropdown.open').forEach((dd) => {
      dd.classList.remove('open');
      const trigger = dd.querySelector('[aria-expanded]');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    });
  }
});

async function loadDbStatusPill() {
  const pill = document.getElementById('dbStatusPill');
  if (!pill) return;

  try {
    const res = await fetch('/api/system/status');
    if (!res.ok) return;
    const data = await res.json();
    const textEl = pill.querySelector('.db-pill-text');
    pill.classList.remove('db-pill-online', 'db-pill-local', 'db-pill-error');

    if (data.mode === 'online') {
      if (data.connected === false) {
        pill.classList.add('db-pill-error');
        if (textEl) textEl.textContent = 'Online · ขาดการเชื่อมต่อ';
        pill.title = data.lastError ? `Supabase: ${data.lastError}` : 'ไม่สามารถเชื่อมต่อ Supabase ได้';
      } else {
        pill.classList.add('db-pill-online');
        if (textEl) textEl.textContent = 'Online · Supabase';
        pill.title = data.host ? `เชื่อมต่อ Supabase: ${data.host}` : 'เชื่อมต่อฐานข้อมูลออนไลน์ (Supabase)';
      }
    } else {
      pill.classList.add('db-pill-local');
      if (textEl) textEl.textContent = 'Local DB · ในเครื่อง';
      pill.title = 'ทำงานในโหมดออฟไลน์ (SQLite ในเครื่อง)';
    }
  } catch (err) {
    // Non-fatal: keep default pill text if status endpoint is unreachable
  }
}

window.refreshDbStatusPill = loadDbStatusPill;

function renderSidebarProjectSwitcher(sidebar, user) {
  if (!sidebar || !user || user.role === 'technician') return;
  const header = sidebar.querySelector('.sidebar-header');
  if (!header) return;

  let wrapper = sidebar.querySelector('#sidebarProjectSwitcher');
  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.id = 'sidebarProjectSwitcher';
    wrapper.className = 'sidebar-project-switcher';
    header.insertAdjacentElement('afterend', wrapper);
  }

  const projects = getAllowedProjects();
  const activeId = getActiveProjectId();
  const isAdmin = user.role === 'admin';

  if (projects.length === 0) {
    if (isAdmin) {
      wrapper.innerHTML = `
        <div class="project-switcher-label">โครงการ / คลังสินค้า</div>
        <div class="project-switcher-static">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
          <span>กำลังโหลดโครงการ...</span>
        </div>
      `;
    } else {
      wrapper.innerHTML = `
        <div class="project-switcher-label">โครงการ / คลังสินค้า</div>
        <div class="project-switcher-warning">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
          <span>ยังไม่ได้กำหนดโครงการ</span>
        </div>
      `;
    }
    return;
  }

  if (isAdmin || projects.length > 1) {
    const optionsHtml = projects.map(p => {
      const selected = Number(p.id) === Number(activeId) ? 'selected' : '';
      return `<option value="${p.id}" ${selected}>${escapeHtml(p.code)} — ${escapeHtml(p.name)}</option>`;
    }).join('');
    wrapper.innerHTML = `
      <label class="project-switcher-label" for="projectSwitcherSelect">โครงการ / คลังที่ใช้งาน</label>
      <div class="project-switcher-select-wrap">
        <svg class="project-switcher-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <select id="projectSwitcherSelect" class="project-switcher-select" aria-label="เลือกโครงการ">${optionsHtml}</select>
        <svg class="project-switcher-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9"></polyline>
        </svg>
      </div>
    `;
    const sel = wrapper.querySelector('#projectSwitcherSelect');
    if (sel) {
      sel.addEventListener('change', (e) => {
        setActiveProjectId(e.target.value);
        window.location.reload();
      });
    }
  } else {
    const p = projects[0];
    wrapper.innerHTML = `
      <div class="project-switcher-label">โครงการที่รับผิดชอบ</div>
      <div class="project-switcher-static" title="${escapeHtml(p.code)} — ${escapeHtml(p.name)}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
        </svg>
        <span>${escapeHtml(p.code)} — ${escapeHtml(p.name)}</span>
      </div>
    `;
  }
}

async function refreshAllowedProjects(sidebar, user) {
  if (!user || user.role === 'technician') return;
  try {
    const res = await fetch('/api/projects/my');
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data) ? data : (Array.isArray(data.projects) ? data.projects : []);
    if (list.length > 0 || user.role === 'staff') {
      setAllowedProjects(list);
      const currentId = getActiveProjectId();
      if (currentId) setActiveProjectId(currentId);
      renderSidebarProjectSwitcher(sidebar, user);
    }
  } catch (_) {}
}

// Render user in sidebar if logged in
document.addEventListener('DOMContentLoaded', () => {
  if (isLoginPage) return;
  const user = getUser();
  if (user) {
    const sidebar = document.querySelector('.sidebar');
    const sidebarNav = document.querySelector('.sidebar-nav');
    
    if (sidebar) {
      renderSidebarProjectSwitcher(sidebar, user);
      refreshAllowedProjects(sidebar, user);

      let footer = sidebar.querySelector('.sidebar-footer');
      if (!footer) {
        footer = document.createElement('div');
        footer.className = 'sidebar-footer';
        footer.id = 'sidebarFooter';
        sidebar.appendChild(footer);
      }

      const displayName = user.name || user.username || 'User';
      const initial = displayName.trim().charAt(0).toUpperCase();
      const isAdmin = user.role === 'admin';
      const isHousekeeper = user.role === 'housekeeper';
      const roleLabel = isAdmin
        ? 'ผู้ดูแลระบบ'
        : (user.role === 'technician' ? 'ช่างซ่อมบำรุง' : (isHousekeeper ? 'แม่บ้าน' : 'เจ้าหน้าที่'));
      const roleClass = isAdmin ? 'role-admin' : 'role-staff';
      const pillTag = isAdmin ? 'a' : 'div';
      const pillHref = isAdmin ? ' href="/db-settings.html"' : '';
      const pillChevron = isAdmin
        ? '<svg class="db-pill-chevron" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>'
        : '';

      footer.innerHTML = `
        <div class="sidebar-status-row">
          <${pillTag}${pillHref} class="db-status-pill" id="dbStatusPill" title="สถานะการเชื่อมต่อฐานข้อมูล">
            <span class="db-pill-dot" aria-hidden="true"></span>
            <span class="db-pill-text">กำลังตรวจสอบ...</span>
            ${pillChevron}
          </${pillTag}>
          <button type="button" onclick="toggleTheme()" class="btn-sidebar-theme-icon" title="สลับโหมดสี" aria-label="สลับโหมดสี"></button>
        </div>
        <div class="sidebar-account-row">
          <div class="user-avatar-badge" aria-hidden="true">${escapeHtml(initial)}</div>
          <div class="user-info-text">
            <div class="user-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</div>
            <div class="user-role-tag ${roleClass}">${roleLabel}</div>
          </div>
          <button type="button" onclick="confirmLogout()" class="btn-sidebar-logout-icon" title="ออกจากระบบ" aria-label="ออกจากระบบ">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <polyline points="16 17 21 12 16 7"></polyline>
              <line x1="21" y1="12" x2="9" y2="12"></line>
            </svg>
          </button>
        </div>
      `;

      updateThemeButtons();
      loadDbStatusPill();

      // Inject Admin Menu
      if (isAdmin && sidebarNav) {
        const sections = sidebarNav.querySelectorAll('.nav-section');
        const toolsSection = sections.length > 1 ? sections[1] : sections[0];
        if (toolsSection) {
          const isProjectsPage = window.location.pathname.includes('projects.html');
          const isUsersPage = window.location.pathname.includes('users.html');
          const isLogsPage = window.location.pathname.includes('logs.html');
          const isDbSettingsPage = window.location.pathname.includes('db-settings.html');

          if (!sidebarNav.querySelector('#nav-projects')) {
            const navUsersExisting = sidebarNav.querySelector('#nav-users');
            const projectsLinkHtml = `
              <a href="/projects.html" class="nav-item ${isProjectsPage ? 'active' : ''}" id="nav-projects">
                <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                </svg>
                <span>จัดการโครงการ</span>
              </a>
            `;
            if (navUsersExisting) {
              navUsersExisting.insertAdjacentHTML('beforebegin', projectsLinkHtml);
            } else {
              toolsSection.insertAdjacentHTML('beforeend', projectsLinkHtml);
            }
          }

          if (!sidebarNav.querySelector('#nav-users')) {
            toolsSection.insertAdjacentHTML('beforeend', `
              <a href="/users.html" class="nav-item ${isUsersPage ? 'active' : ''}" id="nav-users">
                <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path>
                  <circle cx="9" cy="7" r="4"></circle>
                  <path d="M22 21v-2a4 4 0 0 0-3-3.87"></path>
                  <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
                </svg>
                <span>จัดการผู้ใช้งาน</span>
              </a>
            `);
          }
          if (!sidebarNav.querySelector('#nav-logs')) {
            toolsSection.insertAdjacentHTML('beforeend', `
              <a href="/logs.html" class="nav-item ${isLogsPage ? 'active' : ''}" id="nav-logs">
                <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                  <polyline points="14 2 14 8 20 8"></polyline>
                  <line x1="16" y1="13" x2="8" y2="13"></line>
                  <line x1="16" y1="17" x2="8" y2="17"></line>
                  <polyline points="10 9 9 9 8 9"></polyline>
                </svg>
                <span>ประวัติระบบ (Audit Logs)</span>
              </a>
            `);
          }
          if (!sidebarNav.querySelector('#nav-db-settings')) {
            toolsSection.insertAdjacentHTML('beforeend', `
              <a href="/db-settings.html" class="nav-item ${isDbSettingsPage ? 'active' : ''}" id="nav-db-settings">
                <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <ellipse cx="12" cy="5" rx="9" ry="3"></ellipse>
                  <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path>
                  <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path>
                </svg>
                <span>ตั้งค่าฐานข้อมูล</span>
              </a>
            `);
          }
        }
      }

      // Inject Housekeeping Daily Stock link into main warehouse nav on all pages
      if (sidebarNav && !sidebarNav.querySelector('#nav-housekeeping')) {
        const firstSection = sidebarNav.querySelector('.nav-section');
        if (firstSection) {
          const isHousekeepingPage = window.location.pathname.includes('housekeeping.html');
          const hkLinkHtml = `
            <a href="/housekeeping.html" class="nav-item ${isHousekeepingPage ? 'active' : ''}" id="nav-housekeeping">
              <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"></path>
                <rect x="9" y="3" width="6" height="4" rx="1"></rect>
                <line x1="9" y1="12" x2="15" y2="12"></line>
                <line x1="9" y1="16" x2="13" y2="16"></line>
              </svg>
              <span>สต๊อกแม่บ้าน</span>
            </a>
          `;
          const navProductsEl = firstSection.querySelector('#nav-products');
          if (navProductsEl) {
            navProductsEl.insertAdjacentHTML('afterend', hkLinkHtml);
          } else {
            firstSection.insertAdjacentHTML('beforeend', hkLinkHtml);
          }
        }
      }

      if (sidebarNav) {
        if (isHousekeeper) {
          const brandLink = sidebar.querySelector('.sidebar-brand');
          if (brandLink) brandLink.setAttribute('href', '/housekeeping.html');
          sidebarNav.innerHTML = `
            <div class="nav-section">
              <div class="nav-section-title">สต๊อกแม่บ้าน</div>
              <a href="/housekeeping.html" class="nav-item active" id="nav-housekeeping">
                <svg class="nav-svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"></path>
                  <rect x="9" y="3" width="6" height="4" rx="1"></rect>
                  <line x1="9" y1="12" x2="15" y2="12"></line>
                  <line x1="9" y1="16" x2="13" y2="16"></line>
                </svg>
                <span>สต๊อกแม่บ้าน</span>
              </a>
            </div>
          `;
        } else {
          organizeCollapsibleSidebarNav(sidebarNav, isAdmin);
        }
      }
    }
  }
});

// ============================================
// Collapsible Grouped Sidebar Navigation
// ============================================
function loadNavGroupState() {
  try {
    const raw = localStorage.getItem('stock_nav_groups');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (_) {}
  return { main: true, tools: false, admin: false };
}

function saveNavGroupState(state) {
  try {
    localStorage.setItem('stock_nav_groups', JSON.stringify(state));
  } catch (_) {}
}

function organizeCollapsibleSidebarNav(sidebarNav, isAdmin) {
  if (!sidebarNav || sidebarNav.dataset.groupedInit === '1') return;

  const allItems = Array.from(sidebarNav.querySelectorAll('.nav-item'));
  if (allItems.length === 0) return;

  const byId = new Map();
  allItems.forEach((el) => {
    if (el.id) byId.set(el.id, el);
  });

  const mainIds = ['nav-dashboard', 'nav-withdraw', 'nav-stock-in', 'nav-products', 'nav-housekeeping'];
  const toolIds = ['nav-barcode', 'nav-technicians', 'nav-reports'];
  const adminIds = ['nav-projects', 'nav-users', 'nav-logs', 'nav-db-settings'];
  const assigned = new Set();

  const pickItems = (ids) => {
    const list = [];
    ids.forEach((id) => {
      const el = byId.get(id);
      if (el) {
        list.push(el);
        assigned.add(el);
      }
    });
    return list;
  };

  const mainItems = pickItems(mainIds);
  const toolItems = pickItems(toolIds);
  const adminItems = isAdmin ? pickItems(adminIds) : [];

  // Keep any uncategorized items under tools so nothing is ever dropped
  allItems.forEach((el) => {
    if (!assigned.has(el)) {
      if (adminIds.includes(el.id) && !isAdmin) return;
      toolItems.push(el);
      assigned.add(el);
    }
  });

  const groups = [
    { key: 'main', title: 'คลังสินค้า', items: mainItems },
    { key: 'tools', title: 'เครื่องมือและรายงาน', items: toolItems },
    ...(isAdmin && adminItems.length > 0 ? [{ key: 'admin', title: 'ผู้ดูแลระบบ', items: adminItems }] : [])
  ].filter((g) => g.items.length > 0);

  if (groups.length === 0) return;

  const state = loadNavGroupState();
  // Ensure active page's group is always expanded
  groups.forEach((g) => {
    const hasActive = g.items.some((el) => el.classList.contains('active'));
    if (hasActive) {
      state[g.key] = true;
    } else if (typeof state[g.key] !== 'boolean') {
      state[g.key] = g.key === 'main';
    }
  });

  sidebarNav.innerHTML = '';

  // Top compact toolbar with 1-click Expand All / Collapse toggle
  const toolbar = document.createElement('div');
  toolbar.className = 'nav-groups-toolbar';
  toolbar.innerHTML = `
    <span class="nav-groups-toolbar-label">หมวดหมู่เมนู</span>
    <button type="button" class="nav-toggle-all-btn" id="btnToggleAllNavGroups"></button>
  `;
  sidebarNav.appendChild(toolbar);

  const toggleAllBtn = toolbar.querySelector('#btnToggleAllNavGroups');
  const groupEls = new Map();

  function syncToggleAllLabel() {
    const allOpen = groups.every((g) => Boolean(state[g.key]));
    toggleAllBtn.textContent = allOpen ? 'พับเก็บ' : 'แสดงทั้งหมด';
    toggleAllBtn.setAttribute('aria-pressed', allOpen ? 'true' : 'false');
    toggleAllBtn.title = allOpen ? 'ย่อหมวดหมู่เมนูที่ไม่ได้ใช้งาน' : 'กางเมนูทั้งหมดทุกหมวดหมู่';
  }

  function applyGroupState(key) {
    const entry = groupEls.get(key);
    if (!entry) return;
    const isOpen = Boolean(state[key]);
    entry.section.classList.toggle('is-collapsed', !isOpen);
    entry.toggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  }

  groups.forEach((g) => {
    const section = document.createElement('div');
    section.className = 'nav-section nav-group';
    section.dataset.group = g.key;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'nav-group-toggle';
    toggleBtn.innerHTML = `
      <span class="nav-group-toggle-left">
        <span class="nav-group-title">${escapeHtml(g.title)}</span>
        <span class="nav-group-count">${g.items.length}</span>
      </span>
      <svg class="nav-group-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polyline points="6 9 12 15 18 9"></polyline>
      </svg>
    `;

    const body = document.createElement('div');
    body.className = 'nav-group-body';
    const inner = document.createElement('div');
    inner.className = 'nav-group-items';
    g.items.forEach((item) => inner.appendChild(item));
    body.appendChild(inner);

    section.appendChild(toggleBtn);
    section.appendChild(body);
    sidebarNav.appendChild(section);

    groupEls.set(g.key, { section, toggleBtn });
    applyGroupState(g.key);

    toggleBtn.addEventListener('click', () => {
      state[g.key] = !state[g.key];
      applyGroupState(g.key);
      saveNavGroupState(state);
      syncToggleAllLabel();
    });
  });

  toggleAllBtn.addEventListener('click', () => {
    const allOpen = groups.every((g) => Boolean(state[g.key]));
    if (allOpen) {
      // Collapse back to compact mode (keep active group or main open)
      groups.forEach((g) => {
        const hasActive = g.items.some((el) => el.classList.contains('active'));
        state[g.key] = hasActive || g.key === 'main';
      });
    } else {
      groups.forEach((g) => {
        state[g.key] = true;
      });
    }
    groups.forEach((g) => applyGroupState(g.key));
    saveNavGroupState(state);
    syncToggleAllLabel();
  });

  syncToggleAllLabel();
  sidebarNav.dataset.groupedInit = '1';
}

// ============================================
// PWA Service Worker Registration (Desktop & Mobile Installability)
// ============================================
if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
