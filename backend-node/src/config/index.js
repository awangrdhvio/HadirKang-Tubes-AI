'use strict';
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

// Jam server Node.js = satu-satunya sumber waktu. Set TZ sebelum Date dipakai di mana pun.
process.env.TZ = process.env.APP_TIMEZONE || 'Asia/Jakarta';

const ROOT = path.resolve(__dirname, '../..');

module.exports = {
  root: ROOT,
  port: parseInt(process.env.PORT || '3000', 10),
  env: process.env.NODE_ENV || 'development',
  timezone: process.env.TZ,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    name: process.env.DB_NAME || 'hadir_kang',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    timezone: process.env.DB_TIMEZONE || '+07:00',
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'dev-secret-ganti-segera',
    expires: process.env.JWT_EXPIRES || '12h',
    cookieSecure: process.env.COOKIE_SECURE === 'true',
  },
  admin: {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'admin123',
  },
  ai: {
    url: process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000',
    key: process.env.AI_INTERNAL_API_KEY || 'ganti-dengan-kunci-rahasia-internal',
    timeout: parseInt(process.env.AI_TIMEOUT_MS || '15000', 10),
    evalTimeout: parseInt(process.env.AI_EVAL_TIMEOUT_MS || '900000', 10),
  },
  confirmFrames: parseInt(process.env.CONFIRM_FRAMES || '3', 10),
  autoCloseIntervalS: parseInt(process.env.AUTO_CLOSE_INTERVAL_S || '30', 10),
  paths: {
    frontend: path.join(ROOT, '..', 'frontend'),
    uploads: path.join(ROOT, 'uploads'),
    wajah: path.join(ROOT, 'uploads', 'wajah'),
    izin: path.join(ROOT, 'uploads', 'izin'),
    snapshots: path.join(ROOT, 'uploads', 'snapshots'),
  },
};
