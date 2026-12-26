import { api, $, esc, badge, toast, requireAuth, renderAdminShell, clock, openModal, closeModal, fmtNum, lightbox } from '../core.js';
import { startCamera, stopCamera, captureFrame, drawFace, clearCanvas } from '../camera.js';

const user = await requireAuth('admin');
renderAdminShell('kamera', user);
clock.mount($('#clock-stage'));

const video = $('#video');
const overlay = $('#overlay');
const stage = $('#stage');
const COLORS = { scan: '#2563EB', success: '#059669', error: '#DC2626', warning: '#D97706', neutral: '#6B7280' };
const LOOP_GAP_MS = 300;      // jeda antar frame (setelah respons diterima)
const HOLD_RECORDED_MS = 2600; // tampilkan hasil "Tercatat" sebelum memindai lagi

const clientId = crypto.getRandomValues(new Uint32Array(2)).join('');
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
let livenessToken = newToken();
let running = false;
let holdUntil = 0;
let lastState = 'searching';
let sesiList = [];
let anggotaCache = [];

// ------------------------------------------------------------ status UI
function setStatus(tone, text, stageState) {
  const pill = $('#status');
  pill.dataset.tone = tone;
  $('#status-text').textContent = text;
  stage.dataset.state = stageState || tone;
  $('#scanline').classList.toggle('hidden', !(running && (stageState === 'searching')));
}

function setInstruction(text) {
  const el = $('#instruction');
  el.textContent = text || '';
  el.classList.toggle('hidden', !text);
}

function renderMetrics(r, rtt) {
  const t = r.timings || {};
  $('#m-detect').textContent = fmtNum(t.detect_ms, 1);
  $('#m-embed').textContent = fmtNum(t.align_embed_ms, 1);
  $('#m-knn').textContent = fmtNum(t.knn_ms, 2);
  $('#m-total').textContent = fmtNum(t.total_ms, 1);
  $('#m-rtt').textContent = `ms · round-trip ${rtt} ms`;
  $('#m-total-card').className = `stat ${t.total_ms > 1000 ? 'error' : 'success'}`;
  const q = r.quality;
  $('#m-sharp').textContent = q ? fmtNum(q.sharpness, 1) : '–';
  $('#m-bright').textContent = q ? fmtNum(q.brightness, 0) : '–';
  $('#m-dist').textContent = r.match ? fmtNum(r.match.distance, 4) : '–';
  $('#m-thr').textContent = r.match ? fmtNum(r.match.threshold, 2) : '–';
  const warn = q && q.warnings && q.warnings.length ? q.warnings.join(' · ') : '';
  const qw = $('#quality-warning');
  qw.textContent = warn ? `${warn} — perbaiki pencahayaan agar akurasi optimal.` : '';
  qw.classList.toggle('hidden', !warn);
}

function draw(r, color, label, sub) {
  if (r.face) drawFace(overlay, video, r.image_size, r.face, { color, label, sub });
  else clearCanvas(overlay);
}

function addFeed(k, prepend = true) {
  const feed = $('#feed');
  if (feed.querySelector('.empty')) feed.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'feed-item';
  el.innerHTML = `${k.snapshot_url ? `<img src="${esc(k.snapshot_url)}" alt="snapshot ${esc(k.anggota.nama)}" data-zoom="${esc(k.snapshot_url)}">` : '<div class="thumb-empty">manual</div>'}
    <div><div style="font-weight:600">${esc(k.anggota.nama)}</div><small class="mono">${esc(k.jam || '–')} · ${esc(k.metode)}${k.jarak != null ? ` · d=${fmtNum(k.jarak, 3)}` : ''}</small></div>
    ${badge(k.status)}`;
  if (prepend) feed.prepend(el); else feed.appendChild(el);
  $('#feed-count').textContent = feed.querySelectorAll('.feed-item').length;
}

function showLastResult(k) {
  $('#last-result').innerHTML = `<div class="result-card">${k.snapshot_url ? `<img src="${esc(k.snapshot_url)}" alt="">` : ''}
    <div><div class="name">${esc(k.anggota.nama)}</div><small class="mono">${esc(k.anggota.nomor_induk)} · ${esc(k.waktu_presensi || '')}</small><div style="margin-top:6px">${badge(k.status)} ${badge(k.metode)}</div></div></div>`;
}

// ------------------------------------------------------------ pipeline
function render(r, rtt) {
  renderMetrics(r, rtt);
  const nama = r.anggota ? r.anggota.nama : '';
  const dist = r.match ? `d=${fmtNum(r.match.distance, 3)} · sim=${fmtNum(r.match.similarity, 3)}` : '';
  setInstruction(r.liveness && r.liveness.status === 'pending' && $('#liveness').checked ? `${r.liveness.instruction} (${r.liveness.remaining_s}s)` : '');

  // Transisi "Mencari" -> wajah muncul: tampilkan state "Wajah terdeteksi" sebentar
  if (lastState === 'searching' && r.face && r.state !== 'recorded') {
    setStatus('scan', 'Wajah terdeteksi', 'detected');
    draw(r, COLORS.scan, 'Wajah terdeteksi', 'mengekstrak & mencocokkan…');
    lastState = 'detected';
    return;
  }
  lastState = r.state;

  switch (r.state) {
    case 'searching':
      setStatus('neutral', 'Mencari wajah...', 'searching'); clearCanvas(overlay); break;
    case 'quality':
      setStatus('scan', `Wajah terdeteksi — ${r.message}`, 'detected');
      draw(r, COLORS.scan, 'Wajah terdeteksi', r.faces_count > 1 ? `${r.faces_count} wajah · memproses terbesar` : 'tahan posisi / mendekat'); break;
    case 'unknown':
      setStatus('error', r.message || 'Tidak Dikenali', 'unknown'); draw(r, COLORS.error, 'Tidak Dikenali', dist); break;
    case 'spoof':
      setStatus('error', 'Spoofing Terdeteksi', 'spoof'); draw(r, COLORS.error, 'Spoofing Terdeteksi', 'liveness gagal');
      livenessToken = newToken(); holdUntil = Date.now() + 1500; break;
    case 'confirming':
      setStatus('scan', r.message, 'confirming'); draw(r, COLORS.scan, nama, `konfirmasi ${r.confirm}/${r.confirm_required} · ${dist}`); break;
    case 'liveness':
      setStatus('scan', `Dikenali: ${nama} — verifikasi liveness`, 'liveness'); draw(r, COLORS.scan, nama, r.liveness ? r.liveness.instruction : ''); break;
    case 'recorded': {
      const late = r.kehadiran.status === 'terlambat';
      setStatus(late ? 'warning' : 'success', `Tercatat: ${late ? 'Terlambat' : 'Hadir'} — ${nama}`, late ? 'late' : 'recorded');
      draw(r, late ? COLORS.warning : COLORS.success, nama, `${r.kehadiran.jam} · ${dist}`);
      addFeed(r.kehadiran); showLastResult(r.kehadiran);
      toast(`${nama} tercatat ${late ? 'TERLAMBAT' : 'HADIR'} pukul ${r.kehadiran.jam}`, late ? 'warning' : 'success');
      livenessToken = newToken(); holdUntil = Date.now() + HOLD_RECORDED_MS; lastState = 'searching'; break;
    }
    case 'already': {
      const late = r.kehadiran.status === 'terlambat';
      const tone = ['hadir', 'terlambat'].includes(r.kehadiran.status) ? (late ? 'warning' : 'success') : 'warning';
      setStatus(tone, `Sudah tercatat: ${r.kehadiran.status} — ${nama}`, late ? 'late' : 'already');
      draw(r, COLORS[tone], nama, `sudah tercatat ${r.kehadiran.jam || ''}`);
      holdUntil = Date.now() + 1500; lastState = 'searching'; break;
    }
    case 'session_closed':
      setStatus('error', r.message, 'session_closed'); clearCanvas(overlay); stop(false);
      toast(r.message, 'error'); break;
    default:
      setStatus('neutral', r.message || r.state);
  }
}

async function step() {
  if (Date.now() < holdUntil) return;
  const frame = captureFrame(video, 640, 0.72);
  if (!frame) return;
  const t0 = performance.now();
  const r = await api('/api/presensi/recognize', { method: 'POST', body: {
    image: frame.dataUrl, sesi_id: Number($('#sesi').value), liveness: $('#liveness').checked, liveness_token: livenessToken, client_id: clientId,
  } });
  if (!running) return;
  render(r, Math.round(performance.now() - t0));
}

async function loop() {
  if (!running) return;
  try { await step(); } catch (err) {
    setStatus('error', err.message, 'unknown');
    if (err.status === 503 || err.status === 502) { toast(err.message, 'error'); await new Promise((r) => setTimeout(r, 2000)); }
  }
  if (running) setTimeout(loop, LOOP_GAP_MS);
}

async function start() {
  if (!$('#sesi').value) return toast('Belum ada sesi aktif. Buat sesi di Dashboard.', 'warning');
  try {
    await startCamera(video);
  } catch (err) { return toast(err.message, 'error', 6000); }
  $('#placeholder').classList.add('hidden');
  running = true; lastState = 'searching';
  $('#btn-start').disabled = true; $('#btn-stop').disabled = false;
  setStatus('neutral', 'Mencari wajah...', 'searching');
  loop();
}

function stop(resetStatus = true) {
  running = false;
  stopCamera(video);
  clearCanvas(overlay);
  setInstruction('');
  $('#placeholder').classList.remove('hidden');
  $('#btn-start').disabled = false; $('#btn-stop').disabled = true;
  if (resetStatus) setStatus('neutral', 'Kamera nonaktif', 'idle');
  $('#scanline').classList.add('hidden');
}

// ------------------------------------------------------------ sesi
function renderSesiInfo() {
  const s = sesiList.find((x) => String(x.id) === $('#sesi').value);
  $('#stage-sesi').textContent = s ? s.nama_sesi : 'Tidak ada sesi aktif';
  $('#stage-sesi-jam').textContent = s ? `${s.jam_mulai_hm}–${s.jam_selesai_hm} · terlambat > ${s.batas_terlambat_hm}` : '';
  $('#sesi-info').textContent = s ? `Fase: ${s.fase.replace('_', ' ')} · mulai ${s.jam_mulai} · selesai ${s.jam_selesai}` : 'Buat sesi baru di halaman Dashboard.';
}

async function loadFeed() {
  const id = $('#sesi').value;
  $('#feed').innerHTML = '<div class="empty">Belum ada.</div>';
  $('#feed-count').textContent = '0';
  if (!id) return;
  const { data } = await api(`/api/presensi/sesi/${id}`);
  data.filter((k) => k.id && ['hadir', 'terlambat'].includes(k.status)).forEach((k) => addFeed(k, false));
  anggotaCache = data;
}

async function loadSesi() {
  const { data } = await api('/api/sesi/aktif');
  sesiList = data;
  const want = new URLSearchParams(location.search).get('sesi');
  $('#sesi').innerHTML = data.length ? data.map((s) => `<option value="${s.id}">${esc(s.nama_sesi)} (${s.jam_mulai_hm}–${s.jam_selesai_hm})</option>`).join('') : '<option value="">— tidak ada sesi dibuka hari ini —</option>';
  if (want && data.some((s) => String(s.id) === want)) $('#sesi').value = want;
  renderSesiInfo();
  await loadFeed();
}

// ------------------------------------------------------------ manual
function renderManualOptions() {
  const q = $('#m-cari').value.toLowerCase();
  const belum = anggotaCache.filter((k) => k.status === 'belum' && (!q || k.anggota.nama.toLowerCase().includes(q) || k.anggota.nomor_induk.includes(q)));
  $('#m-anggota').innerHTML = belum.length ? belum.map((k) => `<option value="${k.anggota.id}">${esc(k.anggota.nama)} — ${esc(k.anggota.nomor_induk)}</option>`).join('') : '<option disabled>Semua anggota sudah tercatat</option>';
}

$('#btn-manual').addEventListener('click', async () => {
  if (!$('#sesi').value) return toast('Pilih sesi terlebih dahulu', 'warning');
  await loadFeed();
  $('#m-cari').value = '';
  renderManualOptions();
  openModal('modal-manual');
});
$('#m-cari').addEventListener('input', renderManualOptions);
$('#form-manual').addEventListener('submit', async (e) => {
  e.preventDefault();
  const anggotaId = $('#m-anggota').value;
  if (!anggotaId) return toast('Pilih anggota', 'warning');
  try {
    const r = await api('/api/presensi/manual', { method: 'POST', body: { sesi_id: Number($('#sesi').value), anggota_id: Number(anggotaId), status: $('#m-status').value, keterangan: $('#m-ket').value } });
    toast(r.message, 'success');
    if (['hadir', 'terlambat'].includes(r.kehadiran.status)) { addFeed(r.kehadiran); showLastResult(r.kehadiran); }
    closeModal('modal-manual');
    await loadFeed();
  } catch (err) { toast(err.message, 'error'); }
});

$('#btn-tutup').addEventListener('click', async () => {
  const id = $('#sesi').value;
  if (!id) return;
  if (!confirm('Tutup sesi? Anggota yang belum tercatat otomatis diisi izin/sakit (pengajuan disetujui) atau alpa.')) return;
  try {
    const r = await api(`/api/sesi/${id}/tutup`, { method: 'POST' });
    toast(r.message, 'success', 7000);
    stop();
    await loadSesi();
  } catch (err) { toast(err.message, 'error'); }
});

$('#btn-start').addEventListener('click', start);
$('#btn-stop').addEventListener('click', () => stop());
$('#sesi').addEventListener('change', () => { renderSesiInfo(); loadFeed(); });
$('#liveness').addEventListener('change', () => { livenessToken = newToken(); setInstruction(''); });
$('#feed').addEventListener('click', (e) => { const z = e.target.closest('[data-zoom]'); if (z) lightbox(z.dataset.zoom, 'Snapshot bukti presensi'); });
window.addEventListener('beforeunload', () => stopCamera(video));
document.addEventListener('visibilitychange', () => { if (document.hidden && running) stop(); });

loadSesi().catch((err) => toast(err.message, 'error'));
