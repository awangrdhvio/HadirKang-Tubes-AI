'use strict';
const config = require('./config'); // set process.env.TZ lebih dulu
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('path');
const bcrypt = require('bcrypt');
const multer = require('multer');
const { sequelize, User } = require('./models');
const { authenticate, authorize } = require('./middleware/auth');
const { startAutoCloseScheduler } = require('./services/sesi');
const { retrainModel } = require('./services/model');
const { toDateTimeStr } = require('./utils/time');

const app = express();
app.set('trust proxy', 'loopback');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'"],
      objectSrc: ["'self'"],
      frameSrc: ["'self'"],
      upgradeInsecureRequests: null,
    },
  },
  crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: '15mb' }));
app.use(cookieParser());

// ---------------- API ----------------
app.use('/api/auth', require('./routes/auth'));
app.use('/api/time', require('./routes/time'));
app.use('/api/anggota', require('./routes/anggota'));
app.use('/api/sesi', require('./routes/sesi'));
app.use('/api/presensi', require('./routes/presensi'));
app.use('/api/izin', require('./routes/izin'));
app.use('/api/laporan', require('./routes/laporan'));
app.use('/api/evaluasi', require('./routes/evaluasi'));
app.get('/api/health', async (req, res) => {
  let db = 'ok';
  try { await sequelize.authenticate(); } catch (e) { db = e.message; }
  res.json({ status: 'ok', db, server_time: toDateTimeStr(new Date()), timezone: config.timezone });
});
app.use('/api', (req, res) => res.status(404).json({ message: 'Endpoint tidak ditemukan' }));

// File bukti biometrik hanya untuk admin
app.use('/uploads/snapshots', authenticate, authorize('admin'), express.static(config.paths.snapshots, { fallthrough: false }));
app.use('/uploads/wajah', authenticate, authorize('admin'), express.static(config.paths.wajah, { fallthrough: false }));

// ---------------- Frontend statis ----------------
app.use(express.static(config.paths.frontend, { extensions: ['html'] }));
app.get('/', (req, res) => res.sendFile(path.join(config.paths.frontend, 'index.html')));

// ---------------- Error handler ----------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Ukuran file melebihi batas (izin maks 2MB, Excel maks 5MB)' : err.message;
    return res.status(400).json({ message: msg });
  }
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('[error]', err);
  const body = { message: status >= 500 && config.env === 'production' ? 'Terjadi kesalahan server' : err.message };
  if (err.extra) Object.assign(body, err.extra);
  return res.status(status).json(body);
});

async function ensureAdmin() {
  const count = await User.count({ where: { role: 'admin' } });
  if (count === 0) {
    await User.create({ username: config.admin.username, password_hash: await bcrypt.hash(config.admin.password, 10), role: 'admin' });
    console.log(`[init] Akun admin dibuat: ${config.admin.username} / (ADMIN_PASSWORD di .env) — segera ganti password!`);
  }
}

async function start() {
  try {
    await sequelize.authenticate();
    console.log(`[db] Terhubung ke MySQL ${config.db.host}:${config.db.port}/${config.db.name}`);
  } catch (err) {
    console.error('[db] Gagal terhubung ke MySQL:', err.message);
    console.error('     Pastikan MySQL berjalan & database/schema.sql sudah diimpor.');
    process.exit(1);
  }
  await ensureAdmin();
  startAutoCloseScheduler();
  retrainModel().catch((err) => console.warn(`[model] Sinkronisasi awal KNN dilewati: ${err.message}`));
  app.listen(config.port, () => {
    console.log(`[server] Hadir Kang berjalan di http://localhost:${config.port}  (TZ=${config.timezone}, jam server ${toDateTimeStr(new Date())})`);
  });
}

if (require.main === module) start();
module.exports = app;
