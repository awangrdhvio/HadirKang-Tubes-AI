'use strict';
const express = require('express');
const { UniqueConstraintError } = require('sequelize');
const { Anggota, SesiPresensi, Kehadiran } = require('../models');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/http');
const { cekSesiTerbuka, statusKehadiranSekarang, serializeSesi } = require('../services/sesi');
const { saveBase64Jpeg, publicUrl, removeFile } = require('../services/storage');
const { logAktivitas } = require('../services/log');
const ai = require('../services/ai');
const config = require('../config');
const { now, toDateTimeStr, toTimeStr } = require('../utils/time');

const router = express.Router();
router.use(authenticate);

// ------------------------------------------------------------------ //
// Konfirmasi N frame berturut-turut (server-side, per kiosk/klien)
// ------------------------------------------------------------------ //
const tracker = new Map();
const CONFIRM_GAP_MS = 2500;
function confirmStep(key, label) {
  const t = Date.now();
  const st = tracker.get(key);
  if (!st || st.label !== label || t - st.lastAt > CONFIRM_GAP_MS) {
    tracker.set(key, { label, count: 1, lastAt: t });
    return 1;
  }
  st.count += 1;
  st.lastAt = t;
  return st.count;
}
const resetTracker = (key) => tracker.delete(key);
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of tracker) if (t - v.lastAt > 60000) tracker.delete(k);
}, 60000).unref();

const anggotaInfo = (a) => (a ? { id: a.id, nama: a.nama, nomor_induk: a.nomor_induk, unit: a.unit } : null);

function serializeKehadiran(k, a) {
  return {
    id: k.id, sesi_id: k.sesi_id, anggota_id: k.anggota_id, status: k.status,
    waktu_presensi: k.waktu_presensi ? toDateTimeStr(new Date(k.waktu_presensi)) : null,
    jam: k.waktu_presensi ? toTimeStr(new Date(k.waktu_presensi)) : null,
    metode: k.metode, jarak: k.jarak, skor_kemiripan: k.skor_kemiripan, liveness_lolos: k.liveness_lolos,
    snapshot_url: publicUrl(k.snapshot_path), keterangan: k.keterangan,
    anggota: anggotaInfo(a || k.anggota),
  };
}

// ------------------------------------------------------------------ //
// POST /api/presensi/recognize — pipeline real-time kiosk admin
// ------------------------------------------------------------------ //
router.post('/recognize', authorize('admin'), asyncHandler(async (req, res) => {
  const { image, sesi_id: sesiId, liveness = false, liveness_token: livenessToken, client_id: clientId = 'default' } = req.body || {};
  if (!image) throw new HttpError(400, 'Frame kosong');
  const key = `${req.user.id}:${String(clientId).slice(0, 64)}`;
  const serverTime = toDateTimeStr(now());
  const sesi = await SesiPresensi.findByPk(sesiId);
  const cek = cekSesiTerbuka(sesi);
  if (!cek.ok) {
    resetTracker(key);
    return res.json({ state: 'session_closed', message: cek.alasan, server_time: serverTime, sesi: serializeSesi(sesi) });
  }

  const r = await ai.recognize({ image, liveness: !!liveness, liveness_token: livenessToken || null, return_snapshot: true });
  const base = { server_time: serverTime, faces_count: r.faces_count, face: r.face, quality: r.quality,
    timings: r.timings, image_size: r.image_size, liveness: r.liveness, confirm_required: config.confirmFrames };

  if (!r.face) { resetTracker(key); return res.json({ ...base, state: 'searching', message: 'Mencari wajah...' }); }
  if (!r.match) {
    resetTracker(key);
    const issues = (r.quality && r.quality.issues) || [];
    return res.json({ ...base, state: 'quality', message: issues.join('; ') || 'Kualitas frame kurang' });
  }
  const m = r.match;
  const match = { distance: m.distance, similarity: m.similarity, threshold: m.threshold, accepted: m.accepted };
  if (!m.accepted) {
    resetTracker(key);
    return res.json({ ...base, match, state: 'unknown', message: m.reason === 'model_belum_dilatih' ? 'Model belum dilatih (belum ada wajah terdaftar)' : 'Tidak Dikenali' });
  }
  const anggota = await Anggota.findByPk(m.label);
  if (!anggota || !anggota.status_aktif) {
    resetTracker(key);
    return res.json({ ...base, match, state: 'unknown', message: 'Tidak Dikenali' });
  }
  const existing = await Kehadiran.findOne({ where: { sesi_id: sesi.id, anggota_id: anggota.id } });
  if (existing) {
    resetTracker(key);
    return res.json({ ...base, match, state: 'already', anggota: anggotaInfo(anggota), kehadiran: serializeKehadiran(existing, anggota),
      message: `Sudah tercatat: ${existing.status}` });
  }
  if (liveness && r.liveness && r.liveness.status === 'failed') {
    resetTracker(key);
    await ai.livenessReset(r.liveness.token).catch(() => {});
    await logAktivitas(req, 'spoofing_terdeteksi', { sesi_id: sesi.id, kandidat: anggota.id });
    return res.json({ ...base, match, state: 'spoof', anggota: anggotaInfo(anggota), message: 'Spoofing Terdeteksi / liveness gagal' });
  }

  const count = confirmStep(key, String(anggota.id));
  const livenessOk = !liveness || (r.liveness && r.liveness.status === 'passed');
  if (count < config.confirmFrames || !livenessOk) {
    return res.json({ ...base, match, state: livenessOk ? 'confirming' : 'liveness', anggota: anggotaInfo(anggota),
      confirm: Math.min(count, config.confirmFrames),
      message: `Dikenali: ${anggota.nama} (Konfirmasi frame ${Math.min(count, config.confirmFrames)}/${config.confirmFrames})` });
  }

  // ---- Catat presensi: waktu & status dari jam server ----
  resetTracker(key);
  const waktu = now();
  const status = statusKehadiranSekarang(sesi, waktu);
  const snapshotPath = r.snapshot ? saveBase64Jpeg('snapshots', `s${sesi.id}_a${anggota.id}`, r.snapshot) : null;
  let k;
  try {
    k = await Kehadiran.create({
      sesi_id: sesi.id, anggota_id: anggota.id, status, waktu_presensi: waktu, metode: 'wajah',
      jarak: m.distance, skor_kemiripan: m.similarity, liveness_lolos: liveness ? true : null,
      snapshot_path: snapshotPath, dicatat_oleh: req.user.id,
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      removeFile(snapshotPath);
      const ex = await Kehadiran.findOne({ where: { sesi_id: sesi.id, anggota_id: anggota.id } });
      return res.json({ ...base, match, state: 'already', anggota: anggotaInfo(anggota), kehadiran: serializeKehadiran(ex, anggota), message: `Sudah tercatat: ${ex.status}` });
    }
    throw err;
  }
  if (liveness && r.liveness) await ai.livenessReset(r.liveness.token).catch(() => {});
  await logAktivitas(req, 'presensi_wajah', { sesi_id: sesi.id, anggota_id: anggota.id, status, jarak: m.distance });
  return res.json({ ...base, match, state: 'recorded', anggota: anggotaInfo(anggota), kehadiran: serializeKehadiran(k, anggota),
    message: `Tercatat: ${status === 'hadir' ? 'Hadir' : 'Terlambat'}` });
}));

// ------------------------------------------------------------------ //
// Presensi manual (fallback kamera/pencahayaan bermasalah)
// ------------------------------------------------------------------ //
router.post('/manual', authorize('admin'), asyncHandler(async (req, res) => {
  const { sesi_id: sesiId, anggota_id: anggotaId, status = 'auto', keterangan } = req.body || {};
  const sesi = await SesiPresensi.findByPk(sesiId);
  if (!sesi) throw new HttpError(404, 'Sesi tidak ditemukan');
  if (sesi.status !== 'dibuka') throw new HttpError(400, 'Sesi sudah ditutup — ubah data lewat halaman Rekap');
  const anggota = await Anggota.findByPk(anggotaId);
  if (!anggota) throw new HttpError(404, 'Anggota tidak ditemukan');
  const allowed = ['auto', 'hadir', 'terlambat', 'izin', 'sakit'];
  if (!allowed.includes(status)) throw new HttpError(400, 'Status tidak valid');
  const waktu = now();
  const finalStatus = status === 'auto' ? statusKehadiranSekarang(sesi, waktu) : status;
  const [k, created] = await Kehadiran.findOrCreate({
    where: { sesi_id: sesi.id, anggota_id: anggota.id },
    defaults: { status: finalStatus, waktu_presensi: ['hadir', 'terlambat'].includes(finalStatus) ? waktu : null,
      metode: 'manual', keterangan: (keterangan || 'Presensi manual oleh admin').slice(0, 255), dicatat_oleh: req.user.id },
  });
  if (!created) throw new HttpError(409, `${anggota.nama} sudah tercatat (${k.status})`);
  await logAktivitas(req, 'presensi_manual', { sesi_id: sesi.id, anggota_id: anggota.id, status: finalStatus });
  res.status(201).json({ kehadiran: serializeKehadiran(k, anggota), message: `${anggota.nama} dicatat ${finalStatus}` });
}));

// Rekap satu sesi (termasuk anggota yang belum tercatat)
router.get('/sesi/:id', authorize('admin'), asyncHandler(async (req, res) => {
  const sesi = await SesiPresensi.findByPk(req.params.id);
  if (!sesi) throw new HttpError(404, 'Sesi tidak ditemukan');
  const rows = await Kehadiran.findAll({ where: { sesi_id: sesi.id }, include: [{ model: Anggota, as: 'anggota' }], order: [['waktu_presensi', 'DESC'], ['id', 'DESC']] });
  const data = rows.map((k) => serializeKehadiran(k));
  if (sesi.status === 'dibuka') {
    const sudah = new Set(rows.map((k) => k.anggota_id));
    const belum = await Anggota.findAll({ where: { status_aktif: true }, order: [['nama', 'ASC']] });
    belum.filter((a) => !sudah.has(a.id)).forEach((a) => data.push({ id: null, sesi_id: sesi.id, anggota_id: a.id, status: 'belum', waktu_presensi: null, metode: null, anggota: anggotaInfo(a) }));
  }
  const ringkasan = { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0, belum: 0 };
  data.forEach((d) => { ringkasan[d.status] = (ringkasan[d.status] || 0) + 1; });
  res.json({ sesi: serializeSesi(sesi), ringkasan, data });
}));

// Koreksi status oleh admin
router.put('/:id', authorize('admin'), asyncHandler(async (req, res) => {
  const k = await Kehadiran.findByPk(req.params.id, { include: [{ model: Anggota, as: 'anggota' }] });
  if (!k) throw new HttpError(404, 'Data kehadiran tidak ditemukan');
  const { status, keterangan } = req.body || {};
  if (status && !['hadir', 'terlambat', 'izin', 'sakit', 'alpa'].includes(status)) throw new HttpError(400, 'Status tidak valid');
  const before = k.status;
  if (status) k.status = status;
  if (keterangan !== undefined) k.keterangan = String(keterangan).slice(0, 255);
  k.dicatat_oleh = req.user.id;
  await k.save();
  await logAktivitas(req, 'koreksi_kehadiran', { kehadiran_id: k.id, dari: before, ke: k.status });
  res.json({ kehadiran: serializeKehadiran(k) });
}));

router.delete('/:id', authorize('admin'), asyncHandler(async (req, res) => {
  const k = await Kehadiran.findByPk(req.params.id);
  if (!k) throw new HttpError(404, 'Data kehadiran tidak ditemukan');
  removeFile(k.snapshot_path);
  await k.destroy();
  await logAktivitas(req, 'hapus_kehadiran', { kehadiran_id: k.id, sesi_id: k.sesi_id, anggota_id: k.anggota_id });
  res.json({ ok: true });
}));

// Riwayat milik anggota sendiri
router.get('/saya', authorize('anggota'), asyncHandler(async (req, res) => {
  const rows = await Kehadiran.findAll({ where: { anggota_id: req.user.anggota_id }, include: [{ model: SesiPresensi, as: 'sesi' }], order: [['id', 'DESC']], limit: 200 });
  const ringkasan = { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
  rows.forEach((k) => { ringkasan[k.status] += 1; });
  res.json({ ringkasan, data: rows.map((k) => ({ ...serializeKehadiran(k), snapshot_url: undefined, sesi: serializeSesi(k.sesi) })) });
}));

router.post('/liveness/reset', authorize('admin'), asyncHandler(async (req, res) => {
  await ai.livenessReset(req.body && req.body.token);
  res.json({ ok: true });
}));

module.exports = router;
