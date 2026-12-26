'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

for (const dir of [config.paths.wajah, config.paths.izin, config.paths.snapshots]) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Simpan JPEG base64 ke uploads/<sub>/, kembalikan path relatif 'uploads/<sub>/<file>'. */
function saveBase64Jpeg(sub, prefix, b64) {
  if (!b64) return null;
  const clean = b64.includes(',') ? b64.split(',')[1] : b64;
  const name = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.jpg`;
  fs.writeFileSync(path.join(config.paths.uploads, sub, name), Buffer.from(clean, 'base64'));
  return `uploads/${sub}/${name}`;
}

function absolutePath(rel) {
  if (!rel) return null;
  const abs = path.resolve(config.root, rel);
  if (!abs.startsWith(path.resolve(config.paths.uploads))) return null; // cegah path traversal
  return abs;
}

function removeFile(rel) {
  const abs = absolutePath(rel);
  if (abs && fs.existsSync(abs)) fs.unlinkSync(abs);
}

const publicUrl = (rel) => (rel ? `/${rel.replace(/\\/g, '/')}` : null);

module.exports = { saveBase64Jpeg, absolutePath, removeFile, publicUrl };
