'use strict';
const express = require('express');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/http');
const { logAktivitas } = require('../services/log');
const { retrainModel } = require('../services/model');
const ai = require('../services/ai');

const router = express.Router();
router.use(authenticate, authorize('admin'));

router.get('/status', asyncHandler(async (req, res) => {
  const [health, dataset] = await Promise.all([ai.health(), ai.datasetSummary().catch(() => null)]);
  res.json({ health, dataset });
}));

router.post('/run', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const kValues = (Array.isArray(b.k_values) ? b.k_values : [1, 3, 5, 7]).map(Number).filter((k) => Number.isInteger(k) && k >= 1 && k <= 25);
  if (!kValues.length) throw new HttpError(400, 'Nilai k tidak valid');
  const body = {
    k_values: kValues,
    thr_min: Number(b.thr_min ?? 0.6), thr_max: Number(b.thr_max ?? 1.2), thr_step: Number(b.thr_step ?? 0.05),
    gallery_source: b.gallery_source === 'model' ? 'model' : 'dataset',
    resize_width: Number(b.resize_width ?? 640),
  };
  const report = await ai.evaluate(body);
  await logAktivitas(req, 'evaluasi_model', { params: body, best: report.best && { k: report.best.k, threshold: report.best.threshold, far: report.best.far, frr: report.best.frr } });
  res.json(report);
}));

router.get('/latest', asyncHandler(async (req, res) => {
  res.json(await ai.latestEvaluation());
}));

router.get('/report/:fmt', asyncHandler(async (req, res) => {
  const r = await ai.reportStream(req.params.fmt);
  res.setHeader('Content-Type', r.headers['content-type'] || 'application/octet-stream');
  if (r.headers['content-disposition']) res.setHeader('Content-Disposition', r.headers['content-disposition']);
  r.data.pipe(res);
}));

router.get('/model', asyncHandler(async (req, res) => {
  res.json(await ai.getConfig());
}));

// Terapkan k & threshold hasil kalibrasi ke model produksi
router.post('/model/apply', asyncHandler(async (req, res) => {
  const k = req.body && req.body.k !== undefined ? Number(req.body.k) : undefined;
  const threshold = req.body && req.body.threshold !== undefined ? Number(req.body.threshold) : undefined;
  if (k !== undefined && !(Number.isInteger(k) && k >= 1 && k <= 25)) throw new HttpError(400, 'k tidak valid');
  if (threshold !== undefined && !(threshold > 0 && threshold <= 2)) throw new HttpError(400, 'threshold tidak valid');
  const out = await ai.setConfig({ k, threshold });
  await logAktivitas(req, 'kalibrasi_model', { k, threshold });
  res.json(out);
}));

router.post('/model/retrain', asyncHandler(async (req, res) => {
  const out = await retrainModel();
  await logAktivitas(req, 'retrain_model', { n_samples: out.knn.n_samples });
  res.json(out);
}));

module.exports = router;
