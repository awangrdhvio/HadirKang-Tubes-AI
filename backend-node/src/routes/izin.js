'use strict';
const express = require('express');
const fs = require('fs');
const { Izin, Anggota } = require('../models');
const { authenticate, authorize } = require('../middleware/auth');
const { izinUpload } = require('../middleware/upload');
const { asyncHandler, HttpError } = require('../utils/http');
const { logAktivitas } = require('../services/log');
const { absolutePath, removeFile } = require('../services/storage');
const { now, toDateTimeStr, isValidDateStr } = require('../utils/time');

const router = express.Router();
router.use(authenticate);

function serialize(i) {
  return {
    id: i.id, anggota_id: i.anggota_id, jenis: i.jenis, tanggal_mulai: i.tanggal_mulai, tanggal_selesai: i.tanggal_selesai,
    alasan: i.alasan, ada_lampiran: !!i.file_path, file_url: i.file_path ? `/api/izin/${i.id}/file` : null, file_mime: i.file_mime,
    status: i.status, catatan_admin: i.catatan_admin,
    diproses_pada: i.diproses_pada ? toDateTimeStr(new Date(i.diproses_pada)) : null,
    created_at: toDateTimeStr(new Date(i.created_at)),
    anggota: i.anggota ? { id: i.anggota.id, nama: i.anggota.nama, nomor_induk: i.anggota.nomor_induk, unit: i.anggota.unit } : undefined,
  };
}

// Anggota mengajukan izin/sakit (lampiran PDF/JPG/PNG maks 2MB)
router.post('/', authorize('anggota'), izinUpload.single('lampiran'), asyncHandler(async (req, res) => {
  const cleanup = () => req.file && fs.existsSync(req.file.path) && fs.unlinkSync(req.file.path);
  try {
    const { jenis, tanggal_mulai: mulai, tanggal_selesai: selesai, alasan } = req.body || {};
    if (!['izin', 'sakit'].includes(jenis)) throw new HttpError(400, 'Jenis harus izin atau sakit');
    if (!isValidDateStr(mulai) || !isValidDateStr(selesai)) throw new HttpError(400, 'Tanggal tidak valid');
    if (mulai > selesai) throw new HttpError(400, 'Tanggal mulai harus ≤ tanggal selesai');
    const durasi = (new Date(`${selesai}T00:00:00`) - new Date(`${mulai}T00:00:00`)) / 86400000 + 1;
    if (durasi > 31) throw new HttpError(400, 'Rentang maksimal 31 hari');
    if (!alasan || String(alasan).trim().length < 5) throw new HttpError(400, 'Alasan minimal 5 karakter');
    if (jenis === 'sakit' && !req.file) throw new HttpError(400, 'Pengajuan sakit wajib melampirkan surat keterangan');
    const iz = await Izin.create({
      anggota_id: req.user.anggota_id, jenis, tanggal_mulai: mulai, tanggal_selesai: selesai, alasan: String(alasan).trim().slice(0, 2000),
      file_path: req.file ? `uploads/izin/${req.file.filename}` : null, file_mime: req.file ? req.file.mimetype : null,
    });
    await logAktivitas(req, 'ajukan_izin', { izin_id: iz.id });
    res.status(201).json({ izin: serialize(iz), message: 'Pengajuan terkirim, menunggu persetujuan admin' });
  } catch (err) {
    cleanup();
    throw err;
  }
}));

router.get('/saya', authorize('anggota'), asyncHandler(async (req, res) => {
  const rows = await Izin.findAll({ where: { anggota_id: req.user.anggota_id }, order: [['id', 'DESC']] });
  res.json({ data: rows.map(serialize) });
}));

router.delete('/:id', authorize('anggota'), asyncHandler(async (req, res) => {
  const iz = await Izin.findByPk(req.params.id);
  if (!iz || iz.anggota_id !== req.user.anggota_id) throw new HttpError(404, 'Pengajuan tidak ditemukan');
  if (iz.status !== 'menunggu') throw new HttpError(400, 'Pengajuan yang sudah diproses tidak dapat dibatalkan');
  removeFile(iz.file_path);
  await iz.destroy();
  res.json({ ok: true });
}));

router.get('/:id/file', asyncHandler(async (req, res) => {
  const iz = await Izin.findByPk(req.params.id);
  if (!iz || !iz.file_path) throw new HttpError(404, 'Lampiran tidak ditemukan');
  if (req.user.role !== 'admin' && iz.anggota_id !== req.user.anggota_id) throw new HttpError(403, 'Akses ditolak');
  const abs = absolutePath(iz.file_path);
  if (!abs || !fs.existsSync(abs)) throw new HttpError(404, 'File tidak ada di server');
  res.type(iz.file_mime || 'application/octet-stream');
  res.sendFile(abs);
}));

// ---------------- Admin ----------------
router.get('/', authorize('admin'), asyncHandler(async (req, res) => {
  const where = {};
  if (['menunggu', 'disetujui', 'ditolak'].includes(req.query.status)) where.status = req.query.status;
  const rows = await Izin.findAll({ where, include: [{ model: Anggota, as: 'anggota' }], order: [['status', 'ASC'], ['id', 'DESC']], limit: 500 });
  res.json({ data: rows.map(serialize) });
}));

router.put('/:id/proses', authorize('admin'), asyncHandler(async (req, res) => {
  const { status, catatan } = req.body || {};
  if (!['disetujui', 'ditolak'].includes(status)) throw new HttpError(400, 'Status harus disetujui / ditolak');
  const iz = await Izin.findByPk(req.params.id, { include: [{ model: Anggota, as: 'anggota' }] });
  if (!iz) throw new HttpError(404, 'Pengajuan tidak ditemukan');
  iz.status = status;
  iz.catatan_admin = catatan ? String(catatan).slice(0, 255) : null;
  iz.diproses_oleh = req.user.id;
  iz.diproses_pada = now();
  await iz.save();
  await logAktivitas(req, 'proses_izin', { izin_id: iz.id, status });
  res.json({ izin: serialize(iz) });
}));

module.exports = router;
