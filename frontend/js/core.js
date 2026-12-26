// =====================================================================
// Hadir Kang — utilitas bersama (Vanilla ES6 module)
// =====================================================================

/** Escape HTML untuk mencegah XSS saat menyisipkan data ke innerHTML. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ---------------------------------------------------------------- API
export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {}, signal };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error('Tidak dapat terhubung ke server');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (res.status === 401 && !location.pathname.endsWith('/index.html') && location.pathname !== '/') {
    sessionStorage.removeItem('hk_user');
    location.href = '/index.html?expired=1';
    throw new Error('Sesi login berakhir');
  }
  if (!res.ok) {
    const e = new Error((data && data.message) || `HTTP ${res.status}`);
    e.status = res.status; e.data = data;
    throw e;
  }
  return data;
}

export async function requireAuth(role) {
  const { user } = await api('/api/auth/me');
  if (role && user.role !== role) {
    location.href = user.role === 'admin' ? '/admin/dashboard.html' : '/anggota/index.html';
    throw new Error('redirect');
  }
  sessionStorage.setItem('hk_user', JSON.stringify(user));
  return user;
}

export async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* abaikan */ }
  sessionStorage.removeItem('hk_user');
  location.href = '/index.html';
}

// ---------------------------------------------------------------- Jam server (single source of truth)
export class ServerClock {
  constructor() { this.offset = 0; this.tz = 'Asia/Jakarta'; this.synced = false; this.els = []; }

  async sync() {
    const samples = [];
    for (let i = 0; i < 3; i += 1) {
      const t0 = Date.now();
      const r = await api('/api/time');
      const t1 = Date.now();
      samples.push({ offset: r.epoch_ms - (t0 + t1) / 2, rtt: t1 - t0 });
      this.tz = r.timezone || this.tz;
    }
    samples.sort((a, b) => a.rtt - b.rtt);
    this.offset = samples[0].offset; // sampel ber-RTT terkecil paling akurat
    this.synced = true;
  }

  now() { return new Date(Date.now() + this.offset); }

  parts(d = this.now()) {
    const fmt = (o) => new Intl.DateTimeFormat('id-ID', { timeZone: this.tz, ...o }).format(d);
    return {
      time: fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\./g, ':'),
      date: fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    };
  }

  mount(el) {
    if (!el) return;
    el.innerHTML = '<div class="time mono">--:--:--</div><div class="date"><span class="sync-dot"></span><span class="d">Sinkronisasi jam server…</span></div>';
    this.els.push(el);
    if (!this.timer) {
      const tick = () => {
        const p = this.parts();
        this.els.forEach((e) => {
          e.classList.toggle('unsynced', !this.synced);
          e.querySelector('.time').textContent = p.time;
          e.querySelector('.d').textContent = `${p.date} · ${this.synced ? 'jam server' : 'belum sinkron'}`;
        });
      };
      tick();
      this.timer = setInterval(tick, 250);
      const resync = () => this.sync().catch(() => { this.synced = false; });
      resync();
      setInterval(resync, 60000);
    }
  }
}
export const clock = new ServerClock();

// ---------------------------------------------------------------- UI helpers
export function toast(message, type = 'info', ms = 3800) {
  let wrap = $('#toasts');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'toasts'; wrap.className = 'toast-wrap'; document.body.appendChild(wrap); }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

const STATUS_TEXT = { hadir: 'Hadir', terlambat: 'Terlambat', izin: 'Izin', sakit: 'Sakit', alpa: 'Alpa', belum: 'Belum', dibuka: 'Dibuka', ditutup: 'Ditutup', menunggu: 'Menunggu', disetujui: 'Disetujui', ditolak: 'Ditolak', wajah: 'Wajah', manual: 'Manual', otomatis: 'Otomatis' };
export const badge = (status, text) => `<span class="badge badge-${esc(status)}">${esc(text || STATUS_TEXT[status] || status)}</span>`;

export function openModal(id) { const d = document.getElementById(id); if (d && !d.open) d.showModal(); return d; }
export function closeModal(id) { const d = document.getElementById(id); if (d && d.open) d.close(); }
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-close]');
  if (t) { const d = t.closest('dialog'); if (d) d.close(); }
});

export function lightbox(src, caption = '') {
  let d = document.getElementById('lightbox');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'lightbox'; d.className = 'modal lightbox';
    d.innerHTML = '<div class="modal-head"><h3 class="cap"></h3><button class="icon-btn" data-close aria-label="Tutup">×</button></div><div class="modal-body"><img alt=""></div>';
    document.body.appendChild(d);
  }
  d.querySelector('img').src = src;
  d.querySelector('.cap').textContent = caption;
  d.showModal();
}

export function formData(form) {
  const o = {};
  new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v.trim() : v; });
  return o;
}

export const fmtNum = (v, d = 4) => (v === null || v === undefined || v === '' ? '–' : Number(v).toFixed(d));
export const fmtPct = (v, d = 2) => (v === null || v === undefined ? 'n/a' : `${(Number(v) * 100).toFixed(d)}%`);
export const todayStr = () => { const d = clock.now(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

export function setBusy(btn, busy, label) {
  if (!btn) return;
  if (busy) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = label || 'Memproses…'; }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}

// ---------------------------------------------------------------- Shell admin
const ICON = {
  dashboard: '<path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z"/>',
  kamera: '<path d="M12 9a3 3 0 100 6 3 3 0 000-6zm8-4h-3.2l-1.8-2H9L7.2 5H4a2 2 0 00-2 2v12a2 2 0 002 2h16a2 2 0 002-2V7a2 2 0 00-2-2zm-8 13a5 5 0 110-10 5 5 0 010 10z"/>',
  rekap: '<path d="M19 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V5a2 2 0 00-2-2zM9 17H7v-7h2v7zm4 0h-2V7h2v10zm4 0h-2v-4h2v4z"/>',
  anggota: '<path d="M16 11a3 3 0 100-6 3 3 0 000 6zm-8 0a3 3 0 100-6 3 3 0 000 6zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z"/>',
  izin: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zm-1 7V3.5L18.5 9H13zM8 13h8v2H8v-2zm0 4h5v2H8v-2z"/>',
  evaluasi: '<path d="M3 3v18h18v-2H5V3H3zm4 12l4-4 3 3 6-6-1.4-1.4L14 11.2l-3-3-5.4 5.4L7 15z"/>',
  logout: '<path d="M10 17l1.4-1.4L8.8 13H20v-2H8.8l2.6-2.6L10 7l-5 5 5 5zM4 5h8V3H4a2 2 0 00-2 2v14a2 2 0 002 2h8v-2H4V5z"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON[k]}</svg>`;

export function renderAdminShell(active, user) {
  const items = [
    ['dashboard', '/admin/dashboard.html', 'Dashboard & Sesi'],
    ['kamera', '/admin/kamera.html', 'Kamera Presensi'],
    ['rekap', '/admin/rekap.html', 'Rekap Kehadiran'],
    ['anggota', '/admin/anggota.html', 'Anggota & Wajah'],
    ['izin', '/admin/izin.html', 'Izin / Sakit'],
    ['evaluasi', '/admin/evaluasi.html', 'Evaluasi Model AI'],
  ];
  const sb = $('#sidebar');
  sb.innerHTML = `
    <div class="brand"><div class="brand-mark">HK</div><div><b>Hadir Kang</b><small class="muted">Presensi Wajah Cerdas</small></div></div>
    <nav class="nav" aria-label="Navigasi admin">
      ${items.map(([k, href, label]) => `<a href="${href}" class="${k === active ? 'active' : ''}" title="${label}">${svg(k)}<span>${label}</span></a>`).join('')}
      <a href="#" id="nav-logout" title="Keluar">${svg('logout')}<span>Keluar</span></a>
    </nav>
    <div class="sidebar-foot"><div>${esc(user.nama)}</div><small>@${esc(user.username)} · admin</small></div>`;
  $('#nav-logout').addEventListener('click', (e) => { e.preventDefault(); logout(); });
  clock.mount($('#clock'));
}
