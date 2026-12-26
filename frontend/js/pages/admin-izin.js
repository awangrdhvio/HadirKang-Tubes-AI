import { api, $, $$, esc, badge, toast, requireAuth, renderAdminShell, openModal } from '../core.js';

const user = await requireAuth('admin');
renderAdminShell('izin', user);
let status = 'menunggu';
let rows = [];

async function load() {
  const { data } = await api(`/api/izin${status ? `?status=${status}` : ''}`);
  rows = data;
  $('#tbody').innerHTML = data.length ? data.map((i) => `
    <tr>
      <td class="mono"><small>${esc(i.created_at)}</small></td>
      <td><b>${esc(i.anggota.nama)}</b><br><small class="mono">${esc(i.anggota.nomor_induk)}</small></td>
      <td>${badge(i.jenis)}</td>
      <td class="mono">${esc(i.tanggal_mulai)}${i.tanggal_selesai !== i.tanggal_mulai ? `<br>s/d ${esc(i.tanggal_selesai)}` : ''}</td>
      <td style="max-width:280px"><small>${esc(i.alasan)}</small>${i.catatan_admin ? `<br><small class="muted">Catatan: ${esc(i.catatan_admin)}</small>` : ''}</td>
      <td>${i.file_url ? `<button class="btn btn-sm" data-file="${i.id}">Lihat</button>` : '<small class="muted">–</small>'}</td>
      <td>${badge(i.status)}</td>
      <td>${i.status === 'menunggu' ? `<div class="row"><button class="btn btn-sm btn-success" data-ok="${i.id}">Setujui</button><button class="btn btn-sm btn-danger" data-no="${i.id}">Tolak</button></div>` : `<small class="muted">${esc(i.diproses_pada || '')}</small>`}</td>
    </tr>`).join('') : '<tr><td colspan="8" class="empty">Tidak ada pengajuan</td></tr>';
}

$('#tabs').addEventListener('click', (e) => {
  const t = e.target.closest('.tab');
  if (!t) return;
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  status = t.dataset.status;
  load().catch((err) => toast(err.message, 'error'));
});

$('#tbody').addEventListener('click', async (e) => {
  const f = e.target.closest('[data-file]');
  const ok = e.target.closest('[data-ok]');
  const no = e.target.closest('[data-no]');
  if (f) {
    const i = rows.find((r) => String(r.id) === f.dataset.file);
    $('#file-body').innerHTML = i.file_mime === 'application/pdf'
      ? `<object data="${esc(i.file_url)}" type="application/pdf" style="width:100%;height:70vh"><a href="${esc(i.file_url)}" target="_blank" rel="noopener">Buka PDF</a></object>`
      : `<img src="${esc(i.file_url)}" alt="lampiran" style="max-width:100%;border-radius:10px">`;
    openModal('modal-file');
    return;
  }
  if (!ok && !no) return;
  const id = (ok || no).dataset.ok || (ok || no).dataset.no;
  const catatan = no ? prompt('Alasan penolakan (opsional):') : '';
  if (no && catatan === null) return;
  try {
    await api(`/api/izin/${id}/proses`, { method: 'PUT', body: { status: ok ? 'disetujui' : 'ditolak', catatan } });
    toast(ok ? 'Pengajuan disetujui' : 'Pengajuan ditolak', ok ? 'success' : 'warning');
    await load();
  } catch (err) { toast(err.message, 'error'); }
});

load().catch((err) => toast(err.message, 'error'));
