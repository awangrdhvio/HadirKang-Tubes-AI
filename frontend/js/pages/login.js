import { api, $, formData, setBusy } from '../core.js';

const alertBox = $('#login-alert');
const show = (msg) => { alertBox.textContent = msg; alertBox.classList.remove('hidden'); };
if (new URLSearchParams(location.search).get('expired')) show('Sesi login berakhir, silakan masuk kembali.');

// Jika sudah login, langsung arahkan
api('/api/auth/me').then(({ user }) => { location.href = user.role === 'admin' ? '/admin/dashboard.html' : '/anggota/index.html'; }).catch(() => {});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = formData(e.target);
  if (!data.username || !data.password) return show('Username dan password wajib diisi');
  const btn = $('#btn-login');
  setBusy(btn, true, 'Memverifikasi…');
  try {
    const { user } = await api('/api/auth/login', { method: 'POST', body: data });
    sessionStorage.setItem('hk_user', JSON.stringify(user));
    location.href = user.role === 'admin' ? '/admin/dashboard.html' : '/anggota/index.html';
  } catch (err) {
    show(err.message);
    setBusy(btn, false);
  }
});
