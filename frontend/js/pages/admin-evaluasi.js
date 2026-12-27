import { api, $, $$, esc, toast, requireAuth, renderAdminShell, fmtPct, fmtNum, setBusy } from '../core.js';

const user = await requireAuth('admin');
renderAdminShell('evaluasi', user);
let report = null;
let activeK = null;

// ------------------------------------------------------------- status
async function loadStatus() {
  try {
    const { health, dataset } = await api('/api/evaluasi/status');
    const k = health.knn;
    $('#model-status').innerHTML = `
      <div class="metric-line"><span>Model YuNet + SFace</span><b>${health.models_loaded ? '<span style="color:var(--status-success)">dimuat</span>' : `<span style="color:var(--status-error)">gagal: ${esc(health.model_error || '')}</span>`}</b></div>
      <div class="metric-line"><span>KNN terlatih</span><b>${k.trained ? 'ya' : 'belum'}</b></div>
      <div class="metric-line"><span>k (efektif)</span><b>${k.k} (${k.k_effective ?? '–'})</b></div>
      <div class="metric-line"><span>Distance threshold</span><b>${fmtNum(k.distance_threshold, 2)}</b></div>
      <div class="metric-line"><span>Metrik / bobot</span><b>${k.metric} / ${k.weights}</b></div>
      <div class="metric-line"><span>Format dataset</span><b>${esc(k.dataset_format || (k.grayscale ? 'grayscale_112x112' : 'color_112x112'))}</b></div>
      <div class="metric-line"><span>Sampel embedding / anggota</span><b>${k.n_samples} / ${k.n_classes}</b></div>
      <div class="metric-line"><span>Terakhir dilatih</span><b>${esc(k.trained_at || '–')}</b></div>`;
    $('#dataset-info').textContent = dataset ? `dataset: ${dataset.gallery_identities} identitas galeri · ${dataset.validation_images} probe genuine · ${dataset.impostor_images} impostor` : '';
  } catch (err) {
    $('#model-status').innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
  }
}

// ------------------------------------------------------------- chart (canvas vanilla)
function drawChart(k) {
  const canvas = $('#chart');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = rect.width * dpr; canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  const rows = report.grid.filter((g) => g.k === k);
  if (!rows.length) return;
  const pad = { l: 52, r: 16, t: 14, b: 36 };
  const W = rect.width - pad.l - pad.r; const H = rect.height - pad.t - pad.b;
  const tMin = rows[0].threshold; const tMax = rows[rows.length - 1].threshold;
  const x = (t) => pad.l + ((t - tMin) / Math.max(1e-9, tMax - tMin)) * W;
  const y = (v) => pad.t + H - v * H;
  ctx.font = '11px JetBrains Mono, Consolas, monospace';
  ctx.strokeStyle = 'rgba(15, 23, 42, .08)'; ctx.fillStyle = '#4B5563'; ctx.lineWidth = 1;
  for (let i = 0; i <= 5; i += 1) {
    const v = i / 5; ctx.beginPath(); ctx.moveTo(pad.l, y(v)); ctx.lineTo(pad.l + W, y(v)); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(`${(v * 100).toFixed(0)}%`, pad.l - 8, y(v) + 4);
  }
  const stepLbl = Math.ceil(rows.length / 8);
  ctx.textAlign = 'center';
  rows.forEach((r, i) => { if (i % stepLbl === 0 || i === rows.length - 1) ctx.fillText(r.threshold.toFixed(2), x(r.threshold), pad.t + H + 18); });
  ctx.fillText('Euclidean distance threshold', pad.l + W / 2, pad.t + H + 33);

  // target FAR 1%
  ctx.strokeStyle = '#D97706'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(pad.l, y(0.01)); ctx.lineTo(pad.l + W, y(0.01)); ctx.stroke(); ctx.setLineDash([]);
  const line = (key, color) => {
    if (rows[0][key] === null) return;
    ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.beginPath();
    rows.forEach((r, i) => { const px = x(r.threshold); const py = y(r[key]); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    ctx.stroke();
    ctx.fillStyle = color;
    rows.forEach((r) => { ctx.beginPath(); ctx.arc(x(r.threshold), y(r[key]), 2.6, 0, Math.PI * 2); ctx.fill(); });
  };
  line('tar', '#059669'); line('frr', '#2563EB'); line('far', '#DC2626');
  const perk = report.per_k.find((p) => p.k === k);
  const mark = (t, label, dash) => {
    if (t === null || t === undefined) return;
    ctx.strokeStyle = '#1F2937'; ctx.lineWidth = 1.2; ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(x(t), pad.t); ctx.lineTo(x(t), pad.t + H); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#1F2937'; ctx.textAlign = 'left'; ctx.fillText(label, Math.min(x(t) + 5, pad.l + W - 90), pad.t + 12);
  };
  if (perk) mark(perk.eer_threshold, `EER ${fmtPct(perk.eer, 1)}`, [2, 3]);
  if (report.best.k === k) { ctx.save(); ctx.translate(0, 16); mark(report.best.threshold, `terpilih ${report.best.threshold.toFixed(2)}`, []); ctx.restore(); }
}

function renderGrid(k) {
  activeK = k;
  $$('#k-tabs .tab').forEach((t) => t.classList.toggle('active', Number(t.dataset.k) === k));
  $('#grid-k').textContent = `k = ${k}`;
  const b = report.best;
  $('#tb-grid').innerHTML = report.grid.filter((g) => g.k === k).map((g) => `
    <tr class="${g.k === b.k && g.threshold === b.threshold ? 'highlight' : ''}">
      <td class="num">${g.k}</td><td class="num">${g.threshold.toFixed(2)}</td>
      <td class="num" style="color:${g.far !== null && g.far < 0.01 ? 'var(--status-success)' : 'var(--status-error)'}">${fmtPct(g.far)}</td>
      <td class="num">${fmtPct(g.frr)}</td><td class="num">${fmtPct(g.tar)}</td><td class="num">${fmtPct(g.misid_rate)}</td><td class="num">${fmtPct(g.open_set_accuracy)}</td>
    </tr>`).join('');
  drawChart(k);
}

function kpi(label, value, target, pass) {
  const cls = pass === null || pass === undefined ? '' : (pass ? 'success' : 'error');
  const tag = pass === null || pass === undefined ? '' : `<span class="${pass ? 'pass' : 'fail'}">${pass ? 'LULUS' : 'GAGAL'}</span>`;
  return `<div class="stat ${cls}"><div class="label">${label}</div><div class="value" style="font-size:1.45rem">${value}</div><div class="hint">${target} ${tag}</div></div>`;
}

function render(rep) {
  report = rep;
  $('#hasil').classList.remove('hidden');
  const b = rep.best; const t = rep.targets; const lat = rep.latency;
  $('#best-criterion').textContent = b.criterion;
  $('#kpi').innerHTML = [
    kpi('k optimal', b.k, 'KNN euclidean, distance-weighted'),
    kpi('Threshold optimal', b.threshold.toFixed(2), 'jarak Euclidean'),
    kpi('Rank-1 Accuracy', fmtPct(b.rank1_accuracy), 'target ≥ 95%', t.rank1_accuracy_ge_95),
    kpi('FAR', fmtPct(b.far), 'target < 1%', t.far_lt_1),
    kpi('FRR', fmtPct(b.frr), 'ditolak padahal terdaftar'),
    kpi('EER', fmtPct(b.eer), `@ thr ${b.eer_threshold ?? '–'}`),
    kpi('Latensi rata-rata', `${fmtNum(lat.total_ms.mean, 0)} ms`, 'target < 1000 ms (CPU)', t.latency_lt_1000ms),
  ].join('');
  $('#rekomendasi').textContent = rep.recommendation;
  $('#k-tabs').innerHTML = rep.per_k.map((p) => `<button class="tab" data-k="${p.k}">k=${p.k}</button>`).join('');
  $('#tb-perk').innerHTML = rep.per_k.map((p) => `<tr class="${p.k === b.k ? 'highlight' : ''}"><td>${p.k}</td><td class="num">${fmtPct(p.rank1_accuracy)}</td><td class="num">${fmtPct(p.eer)}</td><td class="num">${p.eer_threshold ?? '–'}</td></tr>`).join('');
  const names = { detect_ms: 'YuNet Detection', align_embed_ms: 'SFace Alignment & Embedding', knn_ms: 'KNN Prediction', total_ms: 'TOTAL per frame' };
  $('#tb-lat').innerHTML = Object.entries(names).map(([key, n]) => { const s = lat[key]; return `<tr${key === 'total_ms' ? ' class="highlight"' : ''}><td>${n}</td><td class="num">${fmtNum(s.mean, 2)}</td><td class="num">${fmtNum(s.median, 2)}</td><td class="num">${fmtNum(s.p95, 2)}</td><td class="num">${fmtNum(s.max, 2)}</td></tr>`; }).join('');
  $('#lat-n').textContent = `${lat.total_ms.n} frame · ${lat.device} · resize ${lat.resize_width || 'asli'}`;
  const cm = rep.confusion_matrix;
  $('#tb-cm').innerHTML = `<thead><tr><th></th>${cm.labels.map((l) => `<th class="num">${esc(l)}</th>`).join('')}</tr></thead><tbody>${cm.matrix.map((row, i) => `<tr><th>${esc(cm.labels[i])}</th>${row.map((v, j) => `<td class="${i === j && v ? 'diag' : ''}" style="${i !== j && v ? 'color:var(--status-error);font-weight:700' : ''}">${v}</td>`).join('')}</tr>`).join('')}</tbody>`;
  $('#tb-cr').innerHTML = Object.entries(rep.classification_report).filter(([, v]) => typeof v === 'object').map(([k, v]) => `<tr${k.includes('avg') ? ' class="highlight"' : ''}><td>${esc(k)}</td><td class="num">${fmtNum(v.precision, 4)}</td><td class="num">${fmtNum(v.recall, 4)}</td><td class="num">${fmtNum(v['f1-score'], 4)}</td><td class="num">${v.support}</td></tr>`).join('');
  const c = rep.counts; const m = rep.meta;
  $('#meta').textContent = `Dibuat ${m.generated_at} · galeri ${c.gallery_samples} embedding/${c.gallery_identities} identitas (${m.gallery_source}) · genuine ${c.genuine_probes} (FTA ${c.genuine_fta}) · impostor ${c.impostor_probes} (FTA ${c.impostor_fta}) · ${m.platform} · OpenCV ${m.opencv} · sklearn ${m.sklearn}`;
  renderGrid(b.k);
}

$('#k-tabs').addEventListener('click', (e) => { const t = e.target.closest('[data-k]'); if (t) renderGrid(Number(t.dataset.k)); });
window.addEventListener('resize', () => { if (report && activeK !== null) drawChart(activeK); });

$('#form-eval').addEventListener('submit', async (e) => {
  e.preventDefault();
  const kValues = $$('input[name="k"]:checked').map((i) => Number(i.value));
  if (!kValues.length) return toast('Pilih minimal satu nilai k', 'warning');
  const btn = $('#btn-run');
  setBusy(btn, true, 'Mengevaluasi… (ekstraksi embedding dataset)');
  $('#progress').classList.remove('hidden');
  try {
    const rep = await api('/api/evaluasi/run', { method: 'POST', body: {
      k_values: kValues, thr_min: Number($('#thr_min').value), thr_max: Number($('#thr_max').value), thr_step: Number($('#thr_step').value),
      gallery_source: $('#gallery_source').value, resize_width: Number($('#resize_width').value),
    } });
    render(rep);
    toast('Evaluasi selesai', 'success');
  } catch (err) { toast(err.message, 'error', 8000); } finally { setBusy(btn, false); $('#progress').classList.add('hidden'); }
  return null;
});

$('#btn-apply').addEventListener('click', async () => {
  if (!report) return;
  const { k, threshold } = report.best;
  if (!confirm(`Terapkan k=${k} dan threshold=${threshold.toFixed(2)} ke model produksi (knn.pkl)?`)) return;
  try { await api('/api/evaluasi/model/apply', { method: 'POST', body: { k, threshold } }); toast('Parameter diterapkan ke model produksi', 'success'); await loadStatus(); } catch (err) { toast(err.message, 'error'); }
});
$('#btn-retrain').addEventListener('click', async () => {
  try { const r = await api('/api/evaluasi/model/retrain', { method: 'POST' }); toast(`KNN dilatih ulang: ${r.knn.n_samples} sampel`, 'success'); await loadStatus(); } catch (err) { toast(err.message, 'error'); }
});

await loadStatus();
api('/api/evaluasi/latest').then(render).catch(() => {});
