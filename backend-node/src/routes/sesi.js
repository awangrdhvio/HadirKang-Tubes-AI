'use strict';
const express = require('express');
const { Op, fn, col } = require('sequelize');
const { SesiPresensi, Kehadiran } = require('../models');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/http');
const { serializeSesi, closeSession } = require('../services/sesi');
const { logAktivitas } = require('../services/log');
const { removeFile } = require('../services/storage');
const { now, toDateStr, combine, isValidDateStr } = require('../utils/time');

const router = express.Router();
router.use(authenticate);

async function countsFor(ids) {
  if (!ids.length) return {};
  const rows = await Kehadiran.findAll({ where: { sesi_id: { [Op.in]: ids } }, attributes: ['sesi_id', 'status', [fn('COUNT', col('id')), 'n']], group: ['sesi_id', 'status'], raw: true });
  const out = {};
  for (const r of rows) {
    out[r.sesi_id] = out[r.sesi_id] || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 };
    out[r.sesi_id][r.status] = Number(r.n);
  }
  return out;
}

// Sesi yang sedang dibuka hari ini (admin & anggota)
router.get('/aktif', asyncHandler(async (req, res) => {
  const rows = await SesiPresensi.findAll({ where: { status: 'dibuka', tanggal: toDateStr(now()) }, order: [['jam_mulai', 'ASC']] });
  res.json({ data: rows.map(serializeSesi) });
}));

router.use(authorize('admin'));

router.get('/', asyncHandler(async (req, res) => {
  const where = {};
  if (req.query.tanggal && isValidDateStr(req.query.tanggal)) where.tanggal = req.query.tanggal;
  if (['dibuka', 'ditutup'].includes(req.query.status)) where.status = req.query.status;
  const limit = Math.min(parseInt(req.query.limit || '100', 10) || 100, 500);
  const rows = await SesiPresensi.findAll({ where, order: [['tanggal', 'DESC'], ['jam_mulai', 'DESC']], limit });
  const counts = await countsFor(rows.map((r) => r.id));
  res.json({ data: rows.map((r) => ({ ...serializeSesi(r), rekap: counts[r.id] || { hadir: 0, terlambat: 0, izin: 0, sakit: 0, alpa: 0 } })) });
}));

router.post('/', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const nama = String(b.nama_sesi || '').trim().slice(0, 150);
  const tanggal = b.tanggal || toDateStr(now()); // default: tanggal server
  if (!nama) throw new HttpError(400, 'Nama sesi wajib diisi');
  if (!isValidDateStr(tanggal)) throw new HttpError(400, 'Tanggal tidak valid');
  const mulai = combine(tanggal, b.jam_mulai);
  const batas = combine(tanggal, b.batas_terlambat);
  const selesai = combine(tanggal, b.jam_selesai);
  if (!mulai || !batas || !selesai) throw new HttpError(400, 'Format jam harus HH:MM');
  if (!(mulai <= batas && batas <= selesai && mulai < selesai)) throw new HttpError(400, 'Urutan jam harus: mulai ≤ batas terlambat ≤ selesai');
  if (selesai < now()) throw new HttpError(400, 'Jam selesai sudah lewat menurut jam server');
  const sesi = await SesiPresensi.create({ nama_sesi: nama, tanggal, jam_mulai: mulai, batas_terlambat: batas, jam_selesai: selesai, dibuat_oleh: req.user.id });
  await logAktivitas(req, 'buat_sesi', { sesi_id: sesi.id });
  res.status(201).json({ sesi: serializeSesi(sesi) });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const s = await SesiPresensi.findByPk(req.params.id);
  if (!s) throw new HttpError(404, 'Sesi tidak ditemukan');
  const counts = await countsFor([s.id]);
  res.json({ sesi: { ...serializeSesi(s), rekap: counts[s.id] || {} } });
}));

router.post('/:id/tutup', asyncHandler(async (req, res) => {
  const r = await closeSession(req.params.id, req.user.id);
  if (r.sudahDitutup) throw new HttpError(409, 'Sesi sudah ditutup sebelumnya');
  await logAktivitas(req, 'tutup_sesi', { sesi_id: Number(req.params.id), ...r.dibuat });
  res.json({ sesi: serializeSesi(r.sesi), otomatis: r.dibuat,
    message: `Sesi ditutup. Otomatis: ${r.dibuat.izin} izin, ${r.dibuat.sakit} sakit, ${r.dibuat.alpa} alpa.` });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const s = await SesiPresensi.findByPk(req.params.id);
  if (!s) throw new HttpError(404, 'Sesi tidak ditemukan');
  const snaps = await Kehadiran.findAll({ where: { sesi_id: s.id }, attributes: ['snapshot_path'] });
  await s.destroy();
  snaps.forEach((k) => removeFile(k.snapshot_path));
  await logAktivitas(req, 'hapus_sesi', { sesi_id: s.id, nama: s.nama_sesi });
  res.json({ ok: true });
}));

module.exports = router;
