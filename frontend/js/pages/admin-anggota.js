import { api, $, esc, badge, toast, requireAuth, renderAdminShell, openModal, closeModal, formData, setBusy, lightbox } from '../core.js';
import { startCamera, stopCamera, captureFrame, drawFace, clearCanvas } from '../camera.js';

const user = await requireAuth('admin');
renderAdminShell('anggota', user);
let list = [];

const MIN_DATASET = 50;
const MAX_DATASET = 100;
const UPLOAD_CHUNK = 15;
const BURST_GAP_OK_MS = 45;   // jeda singkat agar 50 frame terkumpul ~4-6 detik sambil tetap bervariasi
const BURST_GAP_ERR_MS = 70;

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
      <td class="num">${a.jumlah_wajah >= MIN_DATASET
        ? `<span style="color:var(--status-success);font-weight:600">${a.jumlah_wajah}</span>`
        : `<span style="color:var(--status-warning);font-weight:600">${a.jumlah_wajah}/${MIN_DATASET}</span>`}</td>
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
  setBusy(btn, true, 'Mengimpor...');
  try {
    const r = await api('/api/anggota/import', { method: 'POST', form: fd });
    $('#import-result').innerHTML = `<div class="alert ${r.gagal.length ? 'alert-warning' : 'alert-success'}">${esc(r.ringkasan)}</div>
      ${r.gagal.length ? `<div class="table-wrap"><table><thead><tr><th>Baris</th><th>Nomor induk</th><th>Alasan</th></tr></thead><tbody>${r.gagal.map((g) => `<tr><td>${g.baris}</td><td>${esc(g.nomor_induk)}</td><td>${esc(g.alasan)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
    await load();
  } catch (err) { toast(err.message, 'error'); } finally { setBusy(btn, false); }
  return null;
});

// ================================================================ enrollment cepat (grayscale 50-100)
const PHASES = [
  'Hadap lurus ke kamera',
  'Toleh perlahan sedikit ke kiri',
  'Toleh perlahan sedikit ke kanan',
  'Sedikit mendongak lalu menunduk',
  'Ekspresi netral atau senyum ringan',
];

let current = null;
let savedCount = 0;
let shots = [];
let camOn = false;
let checking = false;
let bursting = false;
let burstStartedAt = 0;
const enVideo = $('#en-video');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getTarget = () => Math.min(MAX_DATASET, Math.max(MIN_DATASET, Number($('#en-target').value) || MIN_DATASET));
const getRemainingCap = () => {
  const isAppend = $('#en-mode').value === 'tambah';
  return Math.max(0, MAX_DATASET - (isAppend ? savedCount : 0));
};
const totalShotBytes = () => shots.reduce((s, x) => s + (x.bytes || 0), 0);
const fmtKb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

function phasePrompt(count, target) {
  const ratio = Math.min(0.999, count / Math.max(1, target));
  return PHASES[Math.floor(ratio * PHASES.length)];
}

function enStatus(tone, text) {
  $('#en-status').dataset.tone = tone;
  $('#en-status-text').textContent = text;
}

function updateSummary() {
  const target = getTarget();
  const isAppend = $('#en-mode').value === 'tambah';
  const totalAfter = (isAppend ? savedCount : 0) + shots.length;
  const maxNew = getRemainingCap();
  const kb = fmtKb(totalShotBytes());
  const pct = Math.min(100, Math.round((shots.length / target) * 100));

  $('#en-count').textContent = shots.length;
  $('#en-target-label').textContent = target;
  $('#en-progress-bar').style.width = `${pct}%`;
  $('#en-progress-bar').classList.toggle('ready', totalAfter >= MIN_DATASET);
  $('#en-progress-label').textContent = totalAfter >= MIN_DATASET
    ? `Siap disimpan: ${shots.length} gambar baru (total ${totalAfter}, min ${MIN_DATASET})`
    : `Terkumpul ${shots.length} / ${target} gambar grayscale (wajib min ${MIN_DATASET})`;
  $('#en-progress-meta').textContent = kb;

  $('#en-submit').disabled = bursting || shots.length === 0 || totalAfter < MIN_DATASET || totalAfter > MAX_DATASET;
  $('#en-capture').disabled = !camOn || bursting || shots.length >= maxNew;
  $('#en-clear').disabled = bursting || shots.length === 0;
  $('#en-burst').textContent = bursting ? 'Jeda Rekam' : (shots.length > 0 && shots.length < target ? 'Lanjutkan Rekam Cepat' : 'Mulai Rekam Cepat');
  $('#en-burst').classList.toggle('btn-warning', bursting);
  $('#en-burst').classList.toggle('btn-primary', !bursting);
  $('#en-burst').disabled = !bursting && shots.length >= maxNew;

  if (!bursting) {
    if (totalAfter >= MIN_DATASET && shots.length >= target) {
      enStatus('success', `${shots.length} gambar grayscale terkumpul (${kb}) — siap disimpan`);
    } else if (!camOn) {
      enStatus('neutral', 'Nyalakan kamera atau klik Mulai Rekam Cepat');
    } else {
      enStatus('neutral', `Siap rekam · ${phasePrompt(shots.length, target)}`);
    }
  }
}

function renderSlotsFull() {
  const wrap = $('#en-slots');
  if (!shots.length) {
    wrap.innerHTML = `<small class="muted" style="grid-column:1/-1;padding:12px 0;text-align:center">Belum ada gambar terkumpul. Klik Mulai Rekam Cepat untuk mengambil ${getTarget()} gambar grayscale dalam beberapa detik.</small>`;
    updateSummary();
    return;
  }
  wrap.innerHTML = shots.map((s, i) => `
    <div class="pose-slot filled" data-idx="${i}">
      <img src="${s.preview}" alt="dataset ${i + 1}" loading="lazy">
      <span class="idx">${i + 1}</span>
      <button type="button" data-rm="${i}" aria-label="hapus">×</button>
    </div>`).join('');
  wrap.scrollTop = wrap.scrollHeight;
  updateSummary();
}

function appendSlot(shot, idx) {
  const wrap = $('#en-slots');
  if (idx === 0) wrap.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'pose-slot filled';
  el.dataset.idx = String(idx);
  el.innerHTML = `<img src="${shot.preview}" alt="dataset ${idx + 1}"><span class="idx">${idx + 1}</span><button type="button" data-rm="${idx}" aria-label="hapus">×</button>`;
  wrap.appendChild(el);
  wrap.scrollTop = wrap.scrollHeight;
  updateSummary();
}

async function loadGallery() {
  const r = await api(`/api/anggota/${current.id}/wajah`);
  const data = r.data || [];
  savedCount = data.length;
  $('#en-gallery-meta').textContent = `${data.length} gambar · ${r.total_kb ?? 0} KB`;
  $('#en-gallery').innerHTML = data.length
    ? data.map((w, i) => `<div class="pose-slot filled"><img src="${esc(w.image_url)}" alt="" data-zoom="${esc(w.image_url)}" loading="lazy" title="#${i + 1} · ketajaman ${Math.round(w.sharpness || 0)} · ${((w.bytes || 0) / 1024).toFixed(1)} KB"><span class="idx">${i + 1}</span></div>`).join('')
    : '<small class="muted" style="grid-column:1/-1;padding:8px 0;text-align:center">Belum ada dataset wajah tersimpan.</small>';
  updateSummary();
}

function acceptSample(r, fallbackUrl) {
  const shot = {
    preview: r.aligned_preview || fallbackUrl,
    aligned_jpeg: r.aligned_jpeg,
    embedding: r.embedding,
    quality: r.quality || null,
    warnings: r.warnings || [],
    bytes: r.aligned_bytes || Math.round(((r.aligned_jpeg || '').length * 3) / 4),
  };
  const idx = shots.length;
  shots.push(shot);
  appendSlot(shot, idx);
}

async function checkImage(dataUrl, size = null) {
  const maxNew = getRemainingCap();
  if (checking || shots.length >= maxNew) return false;
  checking = true;
  try {
    const r = await api('/api/anggota/enroll/check', {
      method: 'POST',
      body: { image: dataUrl, anggota_id: current.id, check_duplicate: shots.length === 0 },
    });
    const q = r.quality;
    const qb = $('#en-quality');
    if (size && r.face) {
      drawFace($('#en-overlay'), enVideo, size, r.face, {
        color: r.accepted ? '#059669' : '#DC2626',
        label: r.accepted ? `Grayscale #${shots.length + 1}` : 'Ditolak',
      });
    } else {
      clearCanvas($('#en-overlay'));
    }
    if (r.accepted) {
      acceptSample(r, dataUrl);
      const target = getTarget();
      qb.className = 'quality-box ok';
      qb.textContent = `Diterima #${shots.length} (grayscale ${((r.aligned_bytes || 0) / 1024).toFixed(1)} KB) · wajah ${q.face_width}x${q.face_height}px · ketajaman ${q.sharpness}${r.warnings.length ? ` · ${r.warnings.join('; ')}` : ''}`;
      if (bursting) enStatus('scan', `Merekam ${shots.length}/${target} · ${phasePrompt(shots.length, target)}`);
      return true;
    }
    qb.className = 'quality-box bad';
    qb.textContent = `Ditolak: ${r.reasons.join('; ')}${q ? ` (ketajaman ${q.sharpness})` : ''}`;
    if (bursting) enStatus('warning', `Lewati frame: ${r.reasons[0] || 'kualitas kurang'} (${shots.length}/${getTarget()})`);
    else enStatus('error', r.reasons[0] || 'Frame ditolak');
    return false;
  } catch (err) {
    toast(err.message, 'error');
    bursting = false;
    return false;
  } finally {
    checking = false;
  }
}

async function ensureCameraOn() {
  if (camOn) return true;
  try {
    await startCamera(enVideo);
    camOn = true;
    $('#en-placeholder').classList.add('hidden');
    updateSummary();
    return true;
  } catch (err) {
    toast(err.message, 'error');
    return false;
  }
}

async function captureOnce() {
  if (!camOn) return false;
  const f = captureFrame(enVideo, 640, 0.75);
  if (!f) return false;
  return checkImage(f.dataUrl, [f.width, f.height]);
}

function stopBurst() {
  bursting = false;
  updateSummary();
}

async function startBurst() {
  const maxNew = getRemainingCap();
  const target = Math.min(getTarget(), maxNew);
  if (target <= 0) return toast(`Dataset sudah mencapai batas maksimal ${MAX_DATASET} gambar`, 'warning');
  if (shots.length >= target) {
    return toast(`Sudah terkumpul ${shots.length} gambar. Naikkan target atau klik Simpan & Latih Ulang KNN.`, 'info');
  }
  if (!(await ensureCameraOn())) return;

  bursting = true;
  burstStartedAt = performance.now();
  enStatus('scan', `Merekam ${shots.length}/${target} · ${phasePrompt(shots.length, target)}`);
  updateSummary();

  while (bursting && camOn && shots.length < target) {
    const ok = await captureOnce();
    if (!bursting || shots.length >= target) break;
    await sleep(ok ? BURST_GAP_OK_MS : BURST_GAP_ERR_MS);
  }

  const finishedTarget = shots.length >= target;
  bursting = false;
  if (finishedTarget) {
    const elapsed = ((performance.now() - burstStartedAt) / 1000).toFixed(1);
    enStatus('success', `${shots.length} gambar grayscale terkumpul dalam ${elapsed} detik (${fmtKb(totalShotBytes())})`);
    toast(`Rekam cepat selesai: ${shots.length} gambar grayscale dalam ${elapsed} detik`, 'success');
  }
  updateSummary();
}

function openEnroll(a) {
  current = a;
  savedCount = a.jumlah_wajah || 0;
  shots = [];
  bursting = false;
  $('#en-nama').textContent = `${a.nama} (${a.nomor_induk})`;
  $('#en-consent').checked = !!a.persetujuan_biometrik;
  $('#en-mode').value = 'ganti';
  $('#en-target').value = String(MIN_DATASET);
  $('#en-result').innerHTML = '';
  $('#en-quality').className = 'quality-box';
  $('#en-quality').textContent = `Syarat: 1 wajah, ukuran >= 100x100 px, tidak buram. Dataset disimpan otomatis sebagai gambar grayscale 112x112 (ukuran kecil) dan wajib minimal ${MIN_DATASET} gambar per wajah.`;
  renderSlotsFull();
  loadGallery();
  openModal('modal-enroll');
}

function stopEnrollCam() {
  bursting = false;
  camOn = false;
  stopCamera(enVideo);
  clearCanvas($('#en-overlay'));
  $('#en-placeholder').classList.remove('hidden');
  updateSummary();
}

function readFileResized(file, maxW = 960) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result);
      img.onload = () => {
        if (img.width <= maxW) return resolve(reader.result);
        const scale = maxW / img.width;
        const c = document.createElement('canvas');
        c.width = maxW;
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        return resolve(c.toDataURL('image/jpeg', 0.8));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

$('#en-cam').addEventListener('click', ensureCameraOn);
$('#en-capture').addEventListener('click', captureOnce);
$('#en-burst').addEventListener('click', () => {
  if (bursting) stopBurst();
  else startBurst();
});
$('#en-target').addEventListener('change', updateSummary);
$('#en-mode').addEventListener('change', updateSummary);
$('#en-clear').addEventListener('click', () => {
  if (bursting) return;
  shots = [];
  clearCanvas($('#en-overlay'));
  renderSlotsFull();
});

$('#en-file').addEventListener('change', async (e) => {
  const maxNew = getRemainingCap();
  const files = Array.from(e.target.files).slice(0, Math.max(0, maxNew - shots.length));
  e.target.value = '';
  if (!files.length) return;
  stopBurst();
  const qb = $('#en-quality');
  let okCount = 0;
  let rejCount = 0;
  for (let i = 0; i < files.length; i += UPLOAD_CHUNK) {
    const slice = files.slice(i, i + UPLOAD_CHUNK);
    enStatus('scan', `Memproses unggahan ${Math.min(i + slice.length, files.length)}/${files.length} foto...`);
    const dataUrls = await Promise.all(slice.map((f) => readFileResized(f)));
    try {
      const out = await api('/api/anggota/enroll/check-batch', {
        method: 'POST',
        body: { images: dataUrls, anggota_id: current.id, check_duplicate: shots.length === 0 },
      });
      for (const r of out.results) {
        if (shots.length >= maxNew) break;
        if (r.accepted) { acceptSample(r, dataUrls[r.index]); okCount += 1; }
        else rejCount += 1;
      }
    } catch (err) {
      toast(err.message, 'error');
      break;
    }
  }
  qb.className = `quality-box ${okCount ? 'ok' : 'bad'}`;
  qb.textContent = `Unggahan selesai: ${okCount} gambar grayscale diterima, ${rejCount} ditolak (total terkumpul ${shots.length}, ${fmtKb(totalShotBytes())}).`;
  updateSummary();
});

$('#en-slots').addEventListener('click', (e) => {
  if (bursting) return;
  const b = e.target.closest('[data-rm]');
  if (b) {
    shots.splice(Number(b.dataset.rm), 1);
    renderSlotsFull();
  }
});
$('#en-gallery').addEventListener('click', (e) => {
  const z = e.target.closest('[data-zoom]');
  if (z) lightbox(z.dataset.zoom, 'Dataset wajah grayscale 112x112');
});

$('#en-submit').addEventListener('click', async () => {
  if (!$('#en-consent').checked) return toast('Centang persetujuan biometrik anggota terlebih dahulu', 'warning');
  const btn = $('#en-submit');
  setBusy(btn, true, 'Menyimpan dataset grayscale & melatih KNN...');
  try {
    const r = await api(`/api/anggota/${current.id}/enroll`, {
      method: 'POST',
      body: {
        samples: shots.map((s) => ({
          aligned_jpeg: s.aligned_jpeg,
          embedding: s.embedding,
          quality: s.quality,
          warnings: s.warnings,
        })),
        persetujuan: true,
        mode: $('#en-mode').value,
      },
    });
    $('#en-result').innerHTML = `<div class="alert alert-success">${r.tersimpan} gambar grayscale tersimpan (${r.total_kb} KB, total anggota ${r.total_wajah} gambar). ${r.retrain.ok ? `KNN dilatih ulang (${r.retrain.result.knn.n_samples} sampel, ${r.retrain.result.knn.n_classes} anggota).` : `Retrain gagal: ${esc(r.retrain.error)}`}${r.warnings.length ? `<br>Catatan: ${esc(r.warnings.join('; '))}` : ''}</div>`;
    shots = [];
    renderSlotsFull();
    await loadGallery();
    await load();
  } catch (err) {
    $('#en-result').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
  } finally {
    setBusy(btn, false);
    updateSummary();
  }
  return null;
});

$('#en-hapus').addEventListener('click', async () => {
  if (!confirm('Hapus seluruh dataset wajah anggota ini?')) return;
  try {
    await api(`/api/anggota/${current.id}/wajah`, { method: 'DELETE' });
    toast('Dataset wajah dihapus', 'success');
    await loadGallery();
    await load();
  } catch (err) {
    toast(err.message, 'error');
  }
});
$('#modal-enroll').addEventListener('close', stopEnrollCam);

load().catch((err) => toast(err.message, 'error'));
