'use strict';
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const { HttpError } = require('../utils/http');

const IZIN_MIME = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };

const izinUpload = multer({
  storage: multer.diskStorage({
    destination: config.paths.izin,
    filename: (req, file, cb) => cb(null, `izin_${req.user.anggota_id}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${IZIN_MIME[file.mimetype] || path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!IZIN_MIME[file.mimetype]) return cb(new HttpError(400, 'Lampiran harus PDF, JPG, atau PNG'));
    return cb(null, true);
  },
});

const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!/\.xlsx$/i.test(file.originalname)) return cb(new HttpError(400, 'File harus berformat .xlsx'));
    return cb(null, true);
  },
});

module.exports = { izinUpload, excelUpload };
