import { api, $, esc, badge, toast, formData, setBusy, requireAuth, renderAdminShell, clock, todayStr } from '../core.js';

const user = await requireAuth('admin');
renderAdminShell('dashboard', user);

function defaultTimes() {
  const n = clock.now();
  const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  $('#tanggal').value = todayStr();
  $('#jam_mulai').value = hm(n);
  $('#batas_terlambat').value = hm(new Date(n.getTime() + 15 * 60000));
  $('#jam_selesai').value = hm(new Date(n.getTime() + 120 * 60000));
}

async function loadStats() {
  const d = await api('/api/laporan/dashboard');
  const k = d.kehadiran_hari_ini;
  $('#st-anggota').textContent = d.total_anggota;
  $('#st-wajah').textContent = `${d.terdaftar_wajah} wajah terdaftar`;
  $('#st-hadir').textContent = k.hadir + k.terlambat;
  $('#st-telat').textContent = `${k.terlambat} terlambat`;
  $('#st-alpa').textContent = k.alpa;
  $('#st-izinsakit').textContent = `${k.izin + k.sakit} izin/sakit`;
  $('#st-izin').textContent = d.izin_menunggu;
  const max = Math.max(1, ...d.tren.map((t) => t.total));
  $('#tren').innerHTML = d.tren.length ? d.tren.map((t) => `<div class="bar" style="height:${Math.max(3, (t.hadir / max) * 100)}%" title="${esc(t.tanggal)}: ${t.hadir}/${t.total}"><span>${esc(t.tanggal.slice(5))}</span></div>`).join('') : '<div class="empty" style="width:100%">Belum ada data sesi</div>';
  $('#sesi-hari-ini').innerHTML = d.sesi_hari_ini.length ? d.sesi_hari_ini.map((s) => `
    <div class="list-item"><div><div class="title">${esc(s.nama_sesi)}</div><div class="sub mono">${s.jam_mulai_hm}–${s.jam_selesai_hm} · terlambat > ${s.batas_terlambat_hm}</div></div>
    <div class="row">${badge(s.status)}${s.status === 'dibuka' ? `<a class="btn btn-sm btn-primary" href="/admin/kamera.html?sesi=${s.id}">Kamera</a>` : ''}</div></div>`).join('') : '<div class="empty">Belum ada sesi hari ini</div>';
}

async function loadSesi() {
  const q = new URLSearchParams();
  if ($('#filter-tanggal').value) q.set('tanggal', $('#filter-tanggal').value);
  if ($('#filter-status').value) q.set('status', $('#filter-status').value);
  const { data } = await api(`/api/sesi?${q}`);
  $('#tbody-sesi').innerHTML = data.length ? data.map((s) => `
    <tr>
      <td><b>${esc(s.nama_sesi)}</b><br><small>#${s.id} · ${s.fase.replace('_', ' ')}</small></td>
      <td class="mono">${esc(s.tanggal)}</td>
      <td class="mono">${s.jam_mulai_hm}–${s.jam_selesai_hm}<br><small>telat &gt; ${s.batas_terlambat_hm}</small></td>
      <td>${badge(s.status)}</td>
      <td class="num">${s.rekap.hadir}</td><td class="num">${s.rekap.terlambat}</td><td class="num">${s.rekap.izin + s.rekap.sakit}</td><td class="num">${s.rekap.alpa}</td>
      <td><div class="row">
        ${s.status === 'dibuka' ? `<a class="btn btn-sm btn-primary" href="/admin/kamera.html?sesi=${s.id}">Kamera</a><button class="btn btn-sm btn-warning" data-tutup="${s.id}">Tutup</button>` : ''}
        <a class="btn btn-sm" href="/admin/rekap.html?sesi=${s.id}">Rekap</a>
        <button class="btn btn-sm btn-ghost" data-hapus="${s.id}" title="Hapus sesi">Hapus</button>
      </div></td>
    </tr>`).join('') : '<tr><td colspan="9" class="empty">Tidak ada sesi</td></tr>';
}

$('#form-sesi').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#btn-sesi');
  setBusy(btn, true);
  try {
    const r = await api('/api/sesi', { method: 'POST', body: formData(e.target) });
    toast(`Sesi "${r.sesi.nama_sesi}" dibuat`, 'success');
    $('#nama_sesi').value = '';
    await Promise.all([loadSesi(), loadStats()]);
  } catch (err) { toast(err.message, 'error'); } finally { setBusy(btn, false); }
});

$('#tbody-sesi').addEventListener('click', async (e) => {
  const tutup = e.target.closest('[data-tutup]');
  const hapus = e.target.closest('[data-hapus]');
  try {
    if (tutup) {
      if (!confirm('Tutup sesi sekarang? Anggota yang belum tercatat akan otomatis diisi izin/sakit (jika disetujui) atau alpa.')) return;
      const r = await api(`/api/sesi/${tutup.dataset.tutup}/tutup`, { method: 'POST' });
      toast(r.message, 'success', 6000);
    } else if (hapus) {
      if (!confirm('Hapus sesi beserta seluruh data kehadiran & snapshot-nya?')) return;
      await api(`/api/sesi/${hapus.dataset.hapus}`, { method: 'DELETE' });
      toast('Sesi dihapus', 'success');
    } else return;
    await Promise.all([loadSesi(), loadStats()]);
  } catch (err) { toast(err.message, 'error'); }
});

$('#filter-tanggal').addEventListener('change', loadSesi);
$('#filter-status').addEventListener('change', loadSesi);

await clock.sync().catch(() => {});
defaultTimes();
await Promise.all([loadStats(), loadSesi()]).catch((err) => toast(err.message, 'error'));
