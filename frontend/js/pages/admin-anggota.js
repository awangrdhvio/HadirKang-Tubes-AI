import { api, $, esc, badge, toast, requireAuth, renderAdminShell, openModal, closeModal, formData, setBusy, lightbox } from '../core.js';
import { startCamera, stopCamera, captureFrame, drawFace, clearCanvas } from '../camera.js';

const user = await requireAuth('admin');
renderAdminShell('anggota', user);
let list = [];

// ================================================================ daftar
async function load() {
  const q = new URLSearchParams({ q: $('#cari').value, status: $('#filter-status').value });
  const { data } = await api(`/api/anggota?${q}`);
  list = data;
  $('#tbody').innerHTML = data.length ? data.map((a) => `
    <tr>
      <td class="mono">${esc(a.nomor_induk)}</td>
      <td><b>${esc(a.nama)}</b><br><small>${esc(a.email || '')}</small></td>
      <td>${esc(a.unit || '-')}</td>
      <td class="mono"><small>@${esc(a.username || '-')}</small></td>
      <td>${a.persetujuan_biometrik ? badge('ok', 'Disetujui') : badge('muted', 'Belum')}</td>
      <td class="num">${a.jumlah_wajah >= 5 ? `<span style="color:var(--status-success)">${a.jumlah_wajah}</span>` : `<span style="color:var(--status-warning)">${a.jumlah_wajah}</span>`}</td>
      <td>${a.status_aktif ? badge('ok', 'Aktif') : badge('muted', 'Nonaktif')}</td>
      <td><div class="row">
        <button class="btn btn-sm btn-primary" data-enroll="${a.id}">Wajah</button>
        <button class="btn btn-sm" data-edit="${a.id}">Edit</button>
        <button class="btn btn-sm btn-ghost" data-hapus="${a.id}" title="Hapus">Hapus</button>
      </div></td>
    </tr>`).join('') : '<tr><td colspan="8" class="empty">Belum ada anggota. Tambah manual atau impor Excel.</td></tr>';
}
let tCari;
$('#cari').addEventListener('input', () => { clearTimeout(tCari); tCari = setTimeout(load, 250); });
$('#filter-status').addEventListener('change', load);

// ================================================================ tambah/edit
function openForm(a) {
  const f = $('#form-anggota');
  f.reset();
  f.id.value = a ? a.id : '';
  $('#form-title').textContent = a ? `Edit ${a.nama}` : 'Tambah Anggota';
  $('#f-username').classList.toggle('hidden', !!a);
  $('#f-status').classList.toggle('hidden', !a);
  $('#lbl-pw').textContent = a ? 'Reset password (kosongkan jika tidak diubah)' : 'Password (default = nomor induk)';
  if (a) ['nomor_induk', 'nama', 'email', 'unit', 'no_hp'].forEach((k) => { f[k].value = a[k] || ''; });
  if (a) f.status_aktif.value = a.status_aktif ? '1' : '0';
  openModal('modal-form');
}
$('#btn-tambah').addEventListener('click', () => openForm(null));
$('#form-anggota').addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(e.target);
  const btn = $('#btn-save');
  setBusy(btn, true);
  try {
    if (d.id) {
      await api(`/api/anggota/${d.id}`, { method: 'PUT', body: { ...d, status_aktif: d.status_aktif === '1', password: d.password || undefined } });
      toast('Data anggota diperbarui', 'success');
    } else {
      const r = await api('/api/anggota', { method: 'POST', body: d });
      toast(`Anggota ditambahkan · login: ${r.username} · ${r.info}`, 'success', 6000);
    }
    closeModal('modal-form');
    await load();
  } catch (err) { toast(err.message, 'error'); } finally { setBusy(btn, false); }
});

$('#tbody').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-edit]');
  const hp = e.target.closest('[data-hapus]');
  const en = e.target.closest('[data-enroll]');
  if (ed) openForm(list.find((a) => String(a.id) === ed.dataset.edit));
  if (en) openEnroll(list.find((a) => String(a.id) === en.dataset.enroll));
  if (hp) {
    const a = list.find((x) => String(x.id) === hp.dataset.hapus);
    if (!confirm(`Hapus ${a.nama}? Akun, data wajah, kehadiran, dan izin ikut terhapus.`)) return;
    try { await api(`/api/anggota/${a.id}`, { method: 'DELETE' }); toast('Anggota dihapus, model KNN dilatih ulang', 'success'); await load(); } catch (err) { toast(err.message, 'error'); }
  }
});

// ================================================================ impor excel
$('#btn-import').addEventListener('click', () => { $('#form-import').reset(); $('#import-result').innerHTML = ''; openModal('modal-import'); });
$('#form-import').addEventListener('submit', async (e) => {
  e.preventDefault();
  const file = $('#file-xlsx').files[0];
  if (!file) return toast('Pilih file .xlsx', 'warning');
  const fd = new FormData();
  fd.append('file', file);
  const btn = $('#btn-do-import');
  setBusy(btn, true, 'Mengimpor…');
  try {
    const r = await api('/api/anggota/import', { method: 'POST', form: fd });
    $('#import-result').innerHTML = `<div class="alert ${r.gagal.length ? 'alert-warning' : 'alert-success'}">${esc(r.ringkasan)}</div>
      ${r.gagal.length ? `<div class="table-wrap"><table><thead><tr><th>Baris</th><th>Nomor induk</th><th>Alasan</th></tr></thead><tbody>${r.gagal.map((g) => `<tr><td>${g.baris}</td><td>${esc(g.nomor_induk)}</td><td>${esc(g.alasan)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    await load();
  } catch (err) { toast(err.message, 'error'); } finally { setBusy(btn, false); }
  return null;
});

// ================================================================ enrollment
const POSES = ['Lurus ke kamera', 'Toleh sedikit ke kiri', 'Toleh sedikit ke kanan', 'Sedikit mendongak', 'Sedikit menunduk', 'Tersenyum', 'Miring kepala ke kiri', 'Miring kepala ke kanan', 'Jarak sedikit lebih jauh', 'Ekspresi netral'];
const MAX = 10; const MIN = 5;
let current = null; let shots = []; let camOn = false; let checking = false; let autoTimer = null;
const enVideo = $('#en-video');

function enStatus(tone, text) { $('#en-status').dataset.tone = tone; $('#en-status-text').textContent = text; }
function renderSlots() {
  $('#en-slots').innerHTML = Array.from({ length: MAX }, (_, i) => (shots[i]
    ? `<div class="pose-slot filled"><img src="${shots[i].preview}" alt="pose ${i + 1}"><button data-rm="${i}" aria-label="hapus">×</button></div>`
    : `<div class="pose-slot">${i + 1}. ${POSES[i]}</div>`)).join('');
  $('#en-count').textContent = shots.length;
  $('#en-submit').disabled = shots.length < MIN;
  $('#en-capture').disabled = !camOn || shots.length >= MAX;
  if (shots.length < MAX) enStatus('neutral', `Pose ${shots.length + 1}: ${POSES[shots.length]}`);
  else enStatus('success', 'Semua pose terkumpul — siap disimpan');
}

async function loadGallery() {
  const { data } = await api(`/api/anggota/${current.id}/wajah`);
  $('#en-gallery').innerHTML = data.length ? data.map((w) => `<div class="pose-slot filled"><img src="${esc(w.image_url)}" alt="" data-zoom="${esc(w.image_url)}" title="ketajaman ${Math.round(w.sharpness || 0)}"></div>`).join('') : '<small class="muted" style="grid-column:1/-1">Belum ada data wajah.</small>';
}

async function checkImage(dataUrl, size = null) {
  if (checking || shots.length >= MAX) return false;
  checking = true;
  try {
    const r = await api('/api/anggota/enroll/check', { method: 'POST', body: { image: dataUrl, anggota_id: current.id } });
    const q = r.quality;
    const qb = $('#en-quality');
    if (size && r.face) drawFace($('#en-overlay'), enVideo, size, r.face, { color: r.accepted ? '#10B981' : '#EF4444', label: r.accepted ? 'Pose diterima' : 'Ditolak' });
    else clearCanvas($('#en-overlay'));
    if (r.accepted) {
      shots.push({ image: dataUrl, preview: r.aligned_preview || dataUrl });
      qb.className = 'quality-box ok';
      qb.textContent = `Diterima · wajah ${q.face_width}×${q.face_height}px · ketajaman ${q.sharpness} · kecerahan ${q.brightness}${r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''}`;
      renderSlots();
      return true;
    }
    qb.className = 'quality-box bad';
    qb.textContent = `Ditolak: ${r.reasons.join('; ')}${q ? ` (ketajaman ${q.sharpness})` : ''}`;
    enStatus('error', r.reasons[0] || 'Frame ditolak');
    return false;
  } catch (err) { toast(err.message, 'error'); return false; } finally { checking = false; }
}

async function captureOnce() {
  const f = captureFrame(enVideo, 960, 0.9); // resolusi lebih tinggi untuk enrollment
  if (f) await checkImage(f.dataUrl, [f.width, f.height]);
}

function openEnroll(a) {
  current = a; shots = [];
  $('#en-nama').textContent = `${a.nama} (${a.nomor_induk})`;
  $('#en-consent').checked = !!a.persetujuan_biometrik;
  $('#en-result').innerHTML = '';
  $('#en-quality').className = 'quality-box';
  $('#en-quality').textContent = 'Syarat: 1 wajah, ukuran ≥ 100×100 px, tidak buram (Variance of Laplacian), pencahayaan cukup.';
  renderSlots();
  loadGallery();
  openModal('modal-enroll');
}

function stopEnrollCam() {
  camOn = false; clearInterval(autoTimer); $('#en-auto').checked = false;
  stopCamera(enVideo); clearCanvas($('#en-overlay'));
  $('#en-placeholder').classList.remove('hidden');
  renderSlots();
}

$('#en-cam').addEventListener('click', async () => {
  try { await startCamera(enVideo); camOn = true; $('#en-placeholder').classList.add('hidden'); renderSlots(); } catch (err) { toast(err.message, 'error'); }
});
$('#en-capture').addEventListener('click', captureOnce);
$('#en-auto').addEventListener('change', (e) => {
  clearInterval(autoTimer);
  if (e.target.checked) autoTimer = setInterval(() => { if (camOn && shots.length < MAX) captureOnce(); }, 1400);
});
$('#en-file').addEventListener('change', async (e) => {
  for (const file of Array.from(e.target.files).slice(0, MAX - shots.length)) {
    const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
    await checkImage(dataUrl);
  }
  e.target.value = '';
});
$('#en-slots').addEventListener('click', (e) => { const b = e.target.closest('[data-rm]'); if (b) { shots.splice(Number(b.dataset.rm), 1); renderSlots(); } });
$('#en-gallery').addEventListener('click', (e) => { const z = e.target.closest('[data-zoom]'); if (z) lightbox(z.dataset.zoom, 'Wajah aligned 112×112'); });
$('#en-submit').addEventListener('click', async () => {
  if (!$('#en-consent').checked) return toast('Centang persetujuan biometrik anggota terlebih dahulu', 'warning');
  const btn = $('#en-submit');
  setBusy(btn, true, 'Mengekstrak embedding & melatih KNN…');
  try {
    const r = await api(`/api/anggota/${current.id}/enroll`, { method: 'POST', body: { images: shots.map((s) => s.image), persetujuan: true, mode: $('#en-mode').value } });
    $('#en-result').innerHTML = `<div class="alert alert-success">${r.tersimpan} embedding tersimpan. ${r.retrain.ok ? `KNN dilatih ulang (${r.retrain.result.knn.n_samples} sampel, ${r.retrain.result.knn.n_classes} anggota).` : `Retrain gagal: ${esc(r.retrain.error)}`}${r.warnings.length ? `<br>Catatan: ${esc(r.warnings.join('; '))}` : ''}</div>`;
    shots = []; renderSlots(); await loadGallery(); await load();
  } catch (err) {
    $('#en-result').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
  } finally { setBusy(btn, false); renderSlots(); }
  return null;
});
$('#en-hapus').addEventListener('click', async () => {
  if (!confirm('Hapus seluruh data wajah anggota ini?')) return;
  try { await api(`/api/anggota/${current.id}/wajah`, { method: 'DELETE' }); toast('Data wajah dihapus', 'success'); await loadGallery(); await load(); } catch (err) { toast(err.message, 'error'); }
});
$('#modal-enroll').addEventListener('close', stopEnrollCam);

load().catch((err) => toast(err.message, 'error'));
