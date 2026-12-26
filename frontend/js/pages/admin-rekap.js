import { api, $, esc, badge, toast, requireAuth, renderAdminShell, fmtNum, lightbox, todayStr, clock } from '../core.js';

const user = await requireAuth('admin');
renderAdminShell('rekap', user);
let rows = [];
let sesiAktif = null;

const STATUS_OPTS = ['hadir', 'terlambat', 'izin', 'sakit', 'alpa'];

function renderRingkasan(r) {
  const items = [['hadir', 'Hadir', 'success'], ['terlambat', 'Terlambat', 'warning'], ['izin', 'Izin', ''], ['sakit', 'Sakit', ''], ['alpa', 'Alpa', 'error'], ['belum', 'Belum', 'muted']];
  $('#ringkasan').innerHTML = items.map(([k, l, c]) => `<div class="stat ${c}"><div class="label">${l}</div><div class="value">${r[k] || 0}</div></div>`).join('');
}

function renderTable() {
  const q = $('#cari').value.toLowerCase();
  const list = rows.filter((k) => !q || k.anggota.nama.toLowerCase().includes(q) || k.anggota.nomor_induk.includes(q));
  $('#tbody').innerHTML = list.length ? list.map((k) => `
    <tr>
      <td>${k.snapshot_url ? `<img class="thumb" src="${esc(k.snapshot_url)}" alt="snapshot ${esc(k.anggota.nama)}" data-zoom="${esc(k.snapshot_url)}" data-cap="${esc(k.anggota.nama)} · ${esc(k.waktu_presensi || '')} · jarak ${fmtNum(k.jarak, 4)}" loading="lazy">` : `<div class="thumb-empty">${k.metode === 'manual' ? 'manual' : '–'}</div>`}</td>
      <td><b>${esc(k.anggota.nama)}</b><br><small class="mono">${esc(k.anggota.nomor_induk)} · ${esc(k.anggota.unit || '-')}</small></td>
      <td>${badge(k.status)}</td>
      <td class="mono">${esc(k.jam || '–')}</td>
      <td>${k.metode ? badge(k.metode) : '–'}</td>
      <td class="num">${fmtNum(k.jarak, 4)}</td>
      <td class="num">${k.skor_kemiripan != null ? `${(k.skor_kemiripan * 100).toFixed(1)}%` : '–'}</td>
      <td>${k.liveness_lolos === true ? badge('ok', 'Lolos') : (k.metode === 'wajah' ? badge('muted', 'Off') : '–')}</td>
      <td><small>${esc(k.keterangan || '')}</small></td>
      <td>${k.id ? `<div class="row"><select class="select input" data-ubah="${k.id}" style="width:auto;padding:5px 8px;font-size:.8rem" aria-label="Ubah status">${STATUS_OPTS.map((s) => `<option value="${s}" ${s === k.status ? 'selected' : ''}>${s}</option>`).join('')}</select><button class="btn btn-sm btn-ghost" data-hapus="${k.id}" title="Hapus">Hapus</button></div>` : '<small class="muted">menunggu</small>'}</td>
    </tr>`).join('') : '<tr><td colspan="10" class="empty">Tidak ada data</td></tr>';
}

async function loadRekap() {
  const id = $('#sesi').value;
  if (!id) { $('#tbody').innerHTML = '<tr><td colspan="10" class="empty">Belum ada sesi</td></tr>'; return; }
  const r = await api(`/api/presensi/sesi/${id}`);
  sesiAktif = r.sesi;
  rows = r.data;
  $('#sesi-info').textContent = `${r.sesi.tanggal} · ${r.sesi.jam_mulai_hm}–${r.sesi.jam_selesai_hm} · batas terlambat ${r.sesi.batas_terlambat_hm} · status ${r.sesi.status}${r.sesi.ditutup_pada ? ` (ditutup ${r.sesi.ditutup_pada})` : ''}`;
  renderRingkasan(r.ringkasan);
  renderTable();
}

async function loadSesi() {
  const { data } = await api('/api/sesi?limit=200');
  const want = new URLSearchParams(location.search).get('sesi');
  $('#sesi').innerHTML = data.map((s) => `<option value="${s.id}">${esc(s.tanggal)} — ${esc(s.nama_sesi)} (${s.status})</option>`).join('') || '<option value="">Belum ada sesi</option>';
  if (want) $('#sesi').value = want;
  await loadRekap();
}

async function loadPeriode() {
  const r = await api(`/api/laporan/rekap?dari=${$('#dari').value}&sampai=${$('#sampai').value}`);
  $('#tbody-periode').innerHTML = r.data.length ? r.data.map((d) => `<tr><td class="mono">${esc(d.nomor_induk)}</td><td>${esc(d.nama)}</td><td>${esc(d.unit)}</td>
    <td class="num">${d.hadir}</td><td class="num">${d.terlambat}</td><td class="num">${d.izin}</td><td class="num">${d.sakit}</td><td class="num">${d.alpa}</td><td class="num">${d.total_sesi}</td>
    <td class="num" style="color:${d.persentase >= 75 ? 'var(--status-success)' : 'var(--status-error)'}">${d.persentase}%</td></tr>`).join('') : '<tr><td colspan="10" class="empty">Tidak ada data</td></tr>';
}

$('#sesi').addEventListener('change', () => loadRekap().catch((e) => toast(e.message, 'error')));
$('#btn-refresh').addEventListener('click', () => loadRekap().catch((e) => toast(e.message, 'error')));
$('#cari').addEventListener('input', renderTable);
$('#btn-xlsx').addEventListener('click', () => { if ($('#sesi').value) location.href = `/api/laporan/sesi/${$('#sesi').value}/export?format=xlsx`; });
$('#btn-pdf').addEventListener('click', () => { if ($('#sesi').value) location.href = `/api/laporan/sesi/${$('#sesi').value}/export?format=pdf`; });
$('#btn-periode').addEventListener('click', () => loadPeriode().catch((e) => toast(e.message, 'error')));
$('#btn-periode-xlsx').addEventListener('click', () => { location.href = `/api/laporan/rekap?dari=${$('#dari').value}&sampai=${$('#sampai').value}&format=xlsx`; });
$('#btn-periode-pdf').addEventListener('click', () => { location.href = `/api/laporan/rekap?dari=${$('#dari').value}&sampai=${$('#sampai').value}&format=pdf`; });

$('#tbody').addEventListener('click', async (e) => {
  const z = e.target.closest('[data-zoom]');
  if (z) return lightbox(z.dataset.zoom, z.dataset.cap);
  const h = e.target.closest('[data-hapus]');
  if (h && confirm('Hapus data kehadiran ini? (snapshot ikut terhapus)')) {
    try { await api(`/api/presensi/${h.dataset.hapus}`, { method: 'DELETE' }); toast('Dihapus', 'success'); await loadRekap(); } catch (err) { toast(err.message, 'error'); }
  }
  return null;
});
$('#tbody').addEventListener('change', async (e) => {
  const s = e.target.closest('[data-ubah]');
  if (!s) return;
  try { await api(`/api/presensi/${s.dataset.ubah}`, { method: 'PUT', body: { status: s.value, keterangan: `Dikoreksi admin menjadi ${s.value}` } }); toast('Status diperbarui', 'success'); await loadRekap(); } catch (err) { toast(err.message, 'error'); }
});

await clock.sync().catch(() => {});
const t = todayStr();
$('#sampai').value = t; $('#dari').value = `${t.slice(0, 8)}01`;
loadSesi().catch((err) => toast(err.message, 'error'));
