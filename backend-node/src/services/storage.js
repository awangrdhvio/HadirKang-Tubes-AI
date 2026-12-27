'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

for (const dir of [config.paths.wajah, config.paths.izin, config.paths.snapshots]) {
  fs.mkdirSync(dir, { recursive: true });
}

function safeUploadDir(sub) {
  const base = path.resolve(config.paths.uploads);
  const dir = path.resolve(base, sub);
  if (dir !== base && !dir.startsWith(base + path.sep)) {
    throw new Error('Path upload tidak valid');
  }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Simpan JPEG base64 ke uploads/<sub>/, kembalikan path relatif 'uploads/<sub>/<file>'. */
function saveBase64Jpeg(sub, prefix, b64) {
  if (!b64) return null;
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const dir = safeUploadDir(sub);
  const name = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(dir, name), Buffer.from(clean, 'base64'));
  const subNorm = String(sub).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return `uploads/${subNorm}/${name}`;
}

/** Simpan citra dataset wajah grayscale ke folder per anggota: uploads/wajah/<anggotaId>/<seq>_<hex>.jpg. */
function saveDatasetJpeg(anggotaId, seq, b64) {
  if (!b64) return null;
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const buf = Buffer.from(clean, 'base64');
  const folder = `wajah/${String(anggotaId)}`;
  const dir = safeUploadDir(folder);
  const num = String(seq).padStart(3, '0');
  const name = `${num}_${crypto.randomBytes(4).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(dir, name), buf);
  return { path: `uploads/${folder}/${name}`, bytes: buf.length };
}

function absolutePath(rel) {
  if (!rel) return null;
  const base = path.resolve(config.paths.uploads);
  const abs = path.resolve(config.root, rel);
  if (!abs.startsWith(base + path.sep)) return null; // cegah path traversal
  return abs;
}

function getFileSize(rel) {
  const abs = absolutePath(rel);
  if (!abs || !fs.existsSync(abs)) return 0;
  try {
    return fs.statSync(abs).size;
  } catch (err) {
    return 0;
  }
}

function removeFile(rel) {
  const abs = absolutePath(rel);
  if (abs && fs.existsSync(abs)) fs.unlinkSync(abs);
}

function removeMemberWajahDir(anggotaId) {
  const base = path.resolve(config.paths.wajah);
  const dir = path.resolve(base, String(anggotaId));
  if (!dir.startsWith(base + path.sep) || !fs.existsSync(dir)) return;
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch (err) {
    /* abaikan bila folder masih terpakai */
  }
}

const publicUrl = (rel) => (rel ? `/${rel.replace(/\\/g, '/')}` : null);

module.exports = {
  saveBase64Jpeg,
  saveDatasetJpeg,
  absolutePath,
  getFileSize,
  removeFile,
  removeMemberWajahDir,
  publicUrl,
};
