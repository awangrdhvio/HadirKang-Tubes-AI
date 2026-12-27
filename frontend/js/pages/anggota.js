import { api, $, esc, badge, toast, requireAuth, logout, clock, formData, setBusy, todayStr } from '../core.js';

const user = await requireAuth('anggota');
clock.mount($('#clock'));
$('#btn-logout').addEventListener('click', logout);

async function loadProfil() {
  const { anggota: a } = await api('/api/anggota/saya');
  $('#nama').textContent = a.nama;
  $('#nim').textContent = `${a.nomor_induk} · ${a.unit || '-'}`;
  $('#avatar').textContent = a.nama.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const wajahBadge = a.jumlah_wajah >= 50
    ? badge('ok', `Wajah terdaftar (${a.jumlah_wajah} gambar grayscale)`)
    : (a.jumlah_wajah > 0
      ? badge('warn', `Dataset belum lengkap (${a.jumlah_wajah}/50) — hubungi admin`)
      : badge('warn', 'Wajah belum terdaftar — hubungi admin'));
  $('#profil-badges').innerHTML = `${wajahBadge}
    ${a.persetujuan_biometrik ? badge('ok', 'Persetujuan biometrik') : badge('muted', 'Belum ada persetujuan biometrik')}`;
}

async function loadSesi() {
  const [{ data: sesi }, riw] = await Promise.all([api('/api/sesi/aktif'), api('/api/presensi/saya')]);
  const bySesi = new Map(riw.data.map((k) => [k.sesi_id, k]));
  $('#sesi').innerHTML = sesi.length ? sesi.map((s) => {
    const k = bySesi.get(s.id);
    return `<div class="list-item"><div><div class="title">${esc(s.nama_sesi)}</div><div class="sub mono">${s.jam_mulai_hm}–${s.jam_selesai_hm} · terlambat &gt; ${s.batas_terlambat_hm}</div></div>
      ${k ? badge(k.status) : badge('belum', s.fase === 'berlangsung' ? 'Silakan presensi di kiosk' : 'Belum dimulai')}</div>`;
  }).join('') : '<div class="empty">Tidak ada sesi yang dibuka hari ini.</div>';

  const r = riw.ringkasan;
  $('#ringkasan').innerHTML = [['hadir', 'Hadir', 'success'], ['terlambat', 'Terlambat', 'warning'], ['izin', 'Izin/Sakit', ''], ['alpa', 'Alpa', 'error']]
    .map(([k, l, c]) => `<div class="stat ${c}"><div class="label">${l}</div><div class="value">${k === 'izin' ? r.izin + r.sakit : r[k]}</div></div>`).join('');
  $('#riwayat').innerHTML = riw.data.length ? riw.data.map((k) => `
    <div class="list-item"><div><div class="title">${esc(k.sesi ? k.sesi.nama_sesi : 'Sesi')}</div>
      <div class="sub mono">${esc(k.sesi ? k.sesi.tanggal : '')} · ${esc(k.jam || '–')} · ${esc(k.metode)}</div></div>${badge(k.status)}</div>`).join('') : '<div class="empty">Belum ada riwayat.</div>';
}

async function loadIzin() {
  const { data } = await api('/api/izin/saya');
  $('#izin-list').innerHTML = data.length ? data.map((i) => `
    <div class="list-item"><div><div class="title">${badge(i.jenis)} <span class="mono">${esc(i.tanggal_mulai)}${i.tanggal_selesai !== i.tanggal_mulai ? ` → ${esc(i.tanggal_selesai)}` : ''}</span></div>
      <div class="sub">${esc(i.alasan)}${i.catatan_admin ? ` · Admin: ${esc(i.catatan_admin)}` : ''}${i.file_url ? ` · <a href="${esc(i.file_url)}" target="_blank" rel="noopener">lampiran</a>` : ''}</div></div>
      <div class="row">${badge(i.status)}${i.status === 'menunggu' ? `<button class="btn btn-sm btn-ghost" data-batal="${i.id}">Batal</button>` : ''}</div></div>`).join('') : '<div class="empty">Belum ada pengajuan.</div>';
}

$('#izin-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-batal]');
  if (!b || !confirm('Batalkan pengajuan ini?')) return;
  try { await api(`/api/izin/${b.dataset.batal}`, { method: 'DELETE' }); toast('Pengajuan dibatalkan', 'success'); await loadIzin(); } catch (err) { toast(err.message, 'error'); }
});

$('#form-izin').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('#lampiran').files[0];
  if (file && file.size > 2 * 1024 * 1024) return toast('Lampiran melebihi 2MB', 'error');
  if ($('#jenis').value === 'sakit' && !file) return toast('Pengajuan sakit wajib melampirkan surat keterangan', 'warning');
  const btn = $('#btn-izin');
  setBusy(btn, true, 'Mengirim…');
  try {
    const r = await api('/api/izin', { method: 'POST', form: new FormData(e.target) });
    toast(r.message, 'success');
    e.target.reset(); setDates();
    await loadIzin();
  } catch (err) { toast(err.message, 'error'); } finally { setBusy(btn, false); }
  return null;
});

$('#form-pw').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const r = await api('/api/auth/change-password', { method: 'POST', body: formData(e.target) }); toast(r.message, 'success'); e.target.reset(); } catch (err) { toast(err.message, 'error'); }
});

function setDates() { const t = todayStr(); $('#tanggal_mulai').value = t; $('#tanggal_selesai').value = t; }

await clock.sync().catch(() => {});
setDates();
Promise.all([loadProfil(), loadSesi(), loadIzin()]).catch((err) => toast(err.message, 'error'));
setInterval(() => loadSesi().catch(() => {}), 30000);
void user;
