'use strict';
const express = require('express');
const bcrypt = require('bcrypt');
const ExcelJS = require('exceljs');
const { Op } = require('sequelize');
const { sequelize, Anggota, User, FaceEmbedding } = require('../models');
const { authenticate, authorize } = require('../middleware/auth');
const { excelUpload } = require('../middleware/upload');
const { asyncHandler, HttpError } = require('../utils/http');
const { logAktivitas } = require('../services/log');
const { saveDatasetJpeg, getFileSize, removeFile, removeMemberWajahDir, publicUrl } = require('../services/storage');
const { retrainModel } = require('../services/model');
const ai = require('../services/ai');
const { now, toDateTimeStr } = require('../utils/time');

const router = express.Router();
router.use(authenticate);

const MIN_DATASET = 50;
const MAX_DATASET = 100;
const EXTRACT_CHUNK = 25;

const clean = (v, max = 120) => (v === undefined || v === null ? null : String(v).trim().slice(0, max) || null);

function serialize(a) {
  const j = a.toJSON ? a.toJSON() : a;
  return {
    id: j.id, nomor_induk: j.nomor_induk, nama: j.nama, email: j.email, unit: j.unit, no_hp: j.no_hp,
    persetujuan_biometrik: !!j.persetujuan_biometrik,
    tanggal_persetujuan: j.tanggal_persetujuan ? toDateTimeStr(new Date(j.tanggal_persetujuan)) : null,
    status_aktif: !!j.status_aktif,
    jumlah_wajah: j.jumlah_wajah !== undefined ? Number(j.jumlah_wajah) : undefined,
    username: j.akun ? j.akun.username : undefined,
  };
}

async function createAnggotaWithUser(data, t) {
  const nomorInduk = clean(data.nomor_induk, 32);
  const nama = clean(data.nama);
  if (!nomorInduk || !nama) throw new HttpError(400, 'nomor_induk dan nama wajib diisi');
  if (await Anggota.findOne({ where: { nomor_induk: nomorInduk }, transaction: t })) {
    throw new HttpError(409, `Nomor induk ${nomorInduk} sudah terdaftar`);
  }
  const username = clean(data.username, 64) || nomorInduk;
  if (await User.findOne({ where: { username }, transaction: t })) throw new HttpError(409, `Username ${username} sudah dipakai`);
  const password = clean(data.password, 72) || nomorInduk; // default password = nomor induk
  const anggota = await Anggota.create({
    nomor_induk: nomorInduk, nama, email: clean(data.email), unit: clean(data.unit), no_hp: clean(data.no_hp, 20),
  }, { transaction: t });
  await User.create({ username, password_hash: await bcrypt.hash(password, 10), role: 'anggota', anggota_id: anggota.id }, { transaction: t });
  return { anggota, username, passwordDefault: !clean(data.password, 72) };
}

async function safeRetrain() {
  try {
    return { ok: true, result: await retrainModel() };
  } catch (err) {
    console.error('[model] retrain gagal:', err.message);
    return { ok: false, error: err.message };
  }
}

// --------------------------------------------------------------------- //
// Anggota: profil sendiri
// --------------------------------------------------------------------- //
router.get('/saya', authorize('anggota'), asyncHandler(async (req, res) => {
  const a = await Anggota.findByPk(req.user.anggota_id, {
    attributes: { include: [[sequelize.literal('(SELECT COUNT(*) FROM face_embeddings fe WHERE fe.anggota_id = anggota.id)'), 'jumlah_wajah']] },
  });
  if (!a) throw new HttpError(404, 'Data anggota tidak ditemukan');
  res.json({ anggota: serialize(a) });
}));

// --------------------------------------------------------------------- //
// Admin
// --------------------------------------------------------------------- //
router.use(authorize('admin'));

router.get('/', asyncHandler(async (req, res) => {
  const where = {};
  const q = clean(req.query.q);
  if (q) where[Op.or] = [{ nama: { [Op.like]: `%${q}%` } }, { nomor_induk: { [Op.like]: `%${q}%` } }, { unit: { [Op.like]: `%${q}%` } }];
  if (req.query.status === 'aktif') where.status_aktif = true;
  if (req.query.status === 'nonaktif') where.status_aktif = false;
  const rows = await Anggota.findAll({
    where,
    attributes: { include: [[sequelize.literal('(SELECT COUNT(*) FROM face_embeddings fe WHERE fe.anggota_id = anggota.id)'), 'jumlah_wajah']] },
    include: [{ model: User, as: 'akun', attributes: ['username'] }],
    order: [['nama', 'ASC']],
  });
  res.json({ data: rows.map(serialize) });
}));

router.get('/template', asyncHandler(async (req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('anggota');
  ws.columns = [
    { header: 'nomor_induk', key: 'nomor_induk', width: 18 }, { header: 'nama', key: 'nama', width: 28 },
    { header: 'email', key: 'email', width: 28 }, { header: 'unit', key: 'unit', width: 18 },
    { header: 'no_hp', key: 'no_hp', width: 16 }, { header: 'username', key: 'username', width: 16 },
    { header: 'password', key: 'password', width: 16 },
  ];
  ws.addRow({ nomor_induk: '2201001', nama: 'Budi Santoso', email: 'budi@contoh.ac.id', unit: 'TI-3A', no_hp: '081234567890' });
  ws.getRow(1).font = { bold: true };
  const note = wb.addWorksheet('petunjuk');
  note.addRow(['Kolom wajib: nomor_induk, nama. username & password opsional (default = nomor_induk).']);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="template_import_anggota.xlsx"');
  await wb.xlsx.write(res);
  res.end();
}));

function cellText(cell) {
  const v = cell && cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') {
    if (v.text) return String(v.text);
    if (v.richText) return v.richText.map((r) => r.text).join('');
    if (v.result !== undefined) return String(v.result);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
  }
  return String(v);
}

router.post('/import', excelUpload.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'File .xlsx belum dipilih');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(req.file.buffer);
  } catch (err) {
    throw new HttpError(400, 'File Excel tidak dapat dibaca');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new HttpError(400, 'Worksheet kosong');
  const headers = {};
  ws.getRow(1).eachCell((cell, col) => { headers[cellText(cell).trim().toLowerCase().replace(/\s+/g, '_')] = col; });
  if (!headers.nomor_induk || !headers.nama) throw new HttpError(400, 'Header wajib: nomor_induk, nama (lihat template)');

  const berhasil = [];
  const gagal = [];
  for (let r = 2; r <= ws.rowCount; r += 1) {
    const row = ws.getRow(r);
    const get = (k) => (headers[k] ? cellText(row.getCell(headers[k])).trim() : '');
    const data = { nomor_induk: get('nomor_induk'), nama: get('nama'), email: get('email'), unit: get('unit'),
      no_hp: get('no_hp'), username: get('username'), password: get('password') };
    if (!data.nomor_induk && !data.nama) continue; // baris kosong
    try {
      const out = await sequelize.transaction((t) => createAnggotaWithUser(data, t));
      berhasil.push({ baris: r, nomor_induk: out.anggota.nomor_induk, nama: out.anggota.nama, username: out.username,
        password: out.passwordDefault ? '(= nomor induk)' : '(sesuai file)' });
    } catch (err) {
      gagal.push({ baris: r, nomor_induk: data.nomor_induk, alasan: err.message });
    }
  }
  await logAktivitas(req, 'impor_anggota', { berhasil: berhasil.length, gagal: gagal.length });
  res.json({ berhasil, gagal, ringkasan: `${berhasil.length} berhasil, ${gagal.length} gagal` });
}));

router.post('/', asyncHandler(async (req, res) => {
  const out = await sequelize.transaction((t) => createAnggotaWithUser(req.body || {}, t));
  await logAktivitas(req, 'tambah_anggota', { anggota_id: out.anggota.id });
  res.status(201).json({ anggota: serialize(out.anggota), username: out.username,
    info: out.passwordDefault ? 'Password awal = nomor induk' : 'Password sesuai input' });
}));

router.put('/:id', asyncHandler(async (req, res) => {
  const a = await Anggota.findByPk(req.params.id, { include: [{ model: User, as: 'akun' }] });
  if (!a) throw new HttpError(404, 'Anggota tidak ditemukan');
  const b = req.body || {};
  if (b.nomor_induk && clean(b.nomor_induk, 32) !== a.nomor_induk) {
    if (await Anggota.findOne({ where: { nomor_induk: clean(b.nomor_induk, 32) } })) throw new HttpError(409, 'Nomor induk sudah dipakai');
    a.nomor_induk = clean(b.nomor_induk, 32);
  }
  for (const f of ['nama', 'email', 'unit']) if (b[f] !== undefined) a[f] = clean(b[f]);
  if (b.no_hp !== undefined) a.no_hp = clean(b.no_hp, 20);
  if (!a.nama) throw new HttpError(400, 'Nama wajib diisi');
  const statusBerubah = b.status_aktif !== undefined && !!b.status_aktif !== !!a.status_aktif;
  if (b.status_aktif !== undefined) a.status_aktif = !!b.status_aktif;
  await a.save();
  if (a.akun && b.password) {
    if (String(b.password).length < 6) throw new HttpError(400, 'Password minimal 6 karakter');
    a.akun.password_hash = await bcrypt.hash(String(b.password), 10);
    await a.akun.save();
  }
  if (a.akun && b.status_aktif !== undefined) { a.akun.is_active = !!b.status_aktif; await a.akun.save(); }
  const retrain = statusBerubah ? await safeRetrain() : null;
  await logAktivitas(req, 'ubah_anggota', { anggota_id: a.id });
  res.json({ anggota: serialize(a), retrain });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  const a = await Anggota.findByPk(req.params.id, { include: [{ model: FaceEmbedding, as: 'wajah' }] });
  if (!a) throw new HttpError(404, 'Anggota tidak ditemukan');
  a.wajah.forEach((w) => removeFile(w.image_path));
  removeMemberWajahDir(a.id);
  await a.destroy(); // cascade: users, face_embeddings, kehadiran, izin
  const retrain = await safeRetrain();
  await logAktivitas(req, 'hapus_anggota', { anggota_id: Number(req.params.id), nama: a.nama });
  res.json({ ok: true, retrain });
}));

// ---------------- Enrollment wajah (dataset grayscale 50-100 gambar) ----------------
function serializeExtractResult(r) {
  return {
    index: r.index,
    accepted: !!r.accepted,
    reasons: r.reasons || [],
    warnings: r.warnings || [],
    quality: r.quality || null,
    face: r.face || null,
    aligned_preview: r.aligned_jpeg ? `data:image/jpeg;base64,${r.aligned_jpeg}` : null,
    aligned_jpeg: r.accepted ? r.aligned_jpeg : null,
    aligned_bytes: r.aligned_bytes || null,
    grayscale: r.grayscale !== false,
    embedding: r.accepted ? r.embedding : null,
  };
}

function validatePreExtractedSample(s, idx) {
  if (!s || typeof s !== 'object') throw new HttpError(400, `Sampel #${idx + 1} tidak valid`);
  const emb = s.embedding;
  if (!Array.isArray(emb) || emb.length !== 128 || !emb.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new HttpError(400, `Embedding sampel #${idx + 1} tidak valid (harus 128 angka)`);
  }
  const b64 = typeof s.aligned_jpeg === 'string' ? s.aligned_jpeg.trim() : '';
  if (!b64 || b64.length > 80000) {
    throw new HttpError(400, `Gambar grayscale sampel #${idx + 1} tidak valid`);
  }
  return {
    embedding: emb,
    aligned_jpeg: b64,
    quality: s.quality || null,
    warnings: Array.isArray(s.warnings) ? s.warnings : [],
  };
}

router.get('/:id/wajah', asyncHandler(async (req, res) => {
  const rows = await FaceEmbedding.findAll({ where: { anggota_id: req.params.id }, attributes: { exclude: ['embedding'] }, order: [['id', 'ASC']] });
  let totalBytes = 0;
  const data = rows.map((r) => {
    const bytes = getFileSize(r.image_path);
    totalBytes += bytes;
    return {
      id: r.id,
      image_url: publicUrl(r.image_path),
      bytes,
      sharpness: r.sharpness,
      face_width: r.face_width,
      face_height: r.face_height,
      created_at: toDateTimeStr(new Date(r.created_at)),
    };
  });
  res.json({
    data,
    min_dataset: MIN_DATASET,
    max_dataset: MAX_DATASET,
    total_bytes: totalBytes,
    total_kb: Math.round((totalBytes / 1024) * 10) / 10,
  });
}));

// Cek kualitas & ekstrak 1 frame secara instan (dipakai burst capture kamera)
router.post('/enroll/check', asyncHandler(async (req, res) => {
  const { image, anggota_id: anggotaId, check_duplicate: checkDuplicate = true } = req.body || {};
  if (!image) throw new HttpError(400, 'Frame kosong');
  const out = await ai.extract([image], anggotaId, { checkDuplicate });
  res.json(serializeExtractResult(out.results[0]));
}));

// Cek & ekstrak batch (dipakai unggah banyak file foto sekaligus)
router.post('/enroll/check-batch', asyncHandler(async (req, res) => {
  const { images, anggota_id: anggotaId, check_duplicate: checkDuplicate = true } = req.body || {};
  if (!Array.isArray(images) || images.length === 0 || images.length > EXTRACT_CHUNK) {
    throw new HttpError(400, `Kirim 1-${EXTRACT_CHUNK} gambar per batch`);
  }
  const out = await ai.extract(images, anggotaId, { checkDuplicate });
  res.json({ results: out.results.map(serializeExtractResult), accepted: out.accepted });
}));

router.post('/:id/enroll', asyncHandler(async (req, res) => {
  const a = await Anggota.findByPk(req.params.id);
  if (!a) throw new HttpError(404, 'Anggota tidak ditemukan');
  const { images, samples, persetujuan, mode } = req.body || {};
  if (persetujuan !== true) throw new HttpError(400, 'Persetujuan pemrosesan data biometrik anggota wajib dicentang');
  const isAppend = mode === 'tambah';
  const existingCount = isAppend ? await FaceEmbedding.count({ where: { anggota_id: a.id } }) : 0;

  let accepted = [];
  let rejected = [];
  if (Array.isArray(samples) && samples.length > 0) {
    if (samples.length > MAX_DATASET) throw new HttpError(400, `Maksimal ${MAX_DATASET} gambar per wajah`);
    accepted = samples.map(validatePreExtractedSample);
  } else if (Array.isArray(images) && images.length > 0) {
    if (images.length > MAX_DATASET) throw new HttpError(400, `Maksimal ${MAX_DATASET} gambar per wajah`);
    for (let offset = 0; offset < images.length; offset += EXTRACT_CHUNK) {
      const chunk = images.slice(offset, offset + EXTRACT_CHUNK);
      const out = await ai.extract(chunk, a.id, { checkDuplicate: offset === 0 });
      for (const r of out.results) {
        if (r.accepted) accepted.push(r);
        else rejected.push({ index: offset + r.index, reasons: r.reasons });
      }
    }
  } else {
    throw new HttpError(400, `Kirim minimal ${MIN_DATASET} gambar wajah (maksimal ${MAX_DATASET})`);
  }

  const totalAfter = existingCount + accepted.length;
  if (totalAfter < MIN_DATASET) {
    throw new HttpError(
      422,
      `Dataset baru terkumpul ${totalAfter} gambar — setiap wajah wajib minimal ${MIN_DATASET} gambar grayscale`,
      { rejected },
    );
  }
  if (totalAfter > MAX_DATASET) {
    throw new HttpError(
      400,
      `Total dataset melebihi batas maksimal ${MAX_DATASET} gambar (tersimpan ${existingCount}, baru ${accepted.length})`,
    );
  }

  const oldFiles = [];
  const savedFiles = [];
  let savedBytes = 0;
  try {
    await sequelize.transaction(async (t) => {
      if (!isAppend) {
        const old = await FaceEmbedding.findAll({ where: { anggota_id: a.id }, transaction: t });
        old.forEach((o) => oldFiles.push(o.image_path));
        await FaceEmbedding.destroy({ where: { anggota_id: a.id }, transaction: t });
      }
      const rowsToInsert = accepted.map((r, i) => {
        const saved = saveDatasetJpeg(a.id, existingCount + i + 1, r.aligned_jpeg);
        savedFiles.push(saved.path);
        savedBytes += saved.bytes;
        return {
          anggota_id: a.id,
          embedding: r.embedding,
          image_path: saved.path,
          sharpness: r.quality ? r.quality.sharpness : null,
          face_width: r.quality ? r.quality.face_width : null,
          face_height: r.quality ? r.quality.face_height : null,
        };
      });
      await FaceEmbedding.bulkCreate(rowsToInsert, { transaction: t });
      a.persetujuan_biometrik = true;
      a.tanggal_persetujuan = now();
      await a.save({ transaction: t });
    });
  } catch (err) {
    savedFiles.forEach(removeFile);
    throw err;
  }

  oldFiles.forEach(removeFile);
  const retrain = await safeRetrain();
  const warnings = [...new Set(accepted.flatMap((r) => r.warnings || []))];
  const totalKb = Math.round((savedBytes / 1024) * 10) / 10;
  await logAktivitas(req, 'enroll_wajah', {
    anggota_id: a.id,
    tersimpan: accepted.length,
    total_wajah: totalAfter,
    total_kb: totalKb,
    ditolak: rejected.length,
    grayscale: true,
  });
  res.json({
    tersimpan: accepted.length,
    total_wajah: totalAfter,
    total_bytes: savedBytes,
    total_kb: totalKb,
    ditolak: rejected,
    warnings,
    retrain,
  });
}));

router.delete('/:id/wajah', asyncHandler(async (req, res) => {
  const rows = await FaceEmbedding.findAll({ where: { anggota_id: req.params.id } });
  rows.forEach((r) => removeFile(r.image_path));
  await FaceEmbedding.destroy({ where: { anggota_id: req.params.id } });
  removeMemberWajahDir(req.params.id);
  const retrain = await safeRetrain();
  await logAktivitas(req, 'hapus_wajah', { anggota_id: Number(req.params.id), jumlah: rows.length });
  res.json({ ok: true, dihapus: rows.length, retrain });
}));

module.exports = router;
