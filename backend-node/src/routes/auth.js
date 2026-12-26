'use strict';
const express = require('express');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const { User, Anggota } = require('../models');
const { authenticate, signToken, setAuthCookie, COOKIE } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../utils/http');
const { logAktivitas } = require('../services/log');
const { now } = require('../utils/time');

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Terlalu banyak percobaan login, coba lagi 15 menit lagi' } });

const publicUser = (u, a) => ({
  id: u.id, username: u.username, role: u.role, anggota_id: u.anggota_id,
  nama: a ? a.nama : (u.role === 'admin' ? 'Administrator' : u.username),
  nomor_induk: a ? a.nomor_induk : null,
});

router.post('/login', loginLimiter, asyncHandler(async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) throw new HttpError(400, 'Username dan password wajib diisi');
  const user = await User.findOne({ where: { username: String(username).trim() }, include: [{ model: Anggota, as: 'anggota' }] });
  const ok = user && user.is_active && await bcrypt.compare(String(password), user.password_hash);
  if (!ok) {
    await logAktivitas(req, 'login_gagal', { username }, null);
    throw new HttpError(401, 'Username atau password salah');
  }
  if (user.anggota && !user.anggota.status_aktif) throw new HttpError(403, 'Keanggotaan tidak aktif');
  user.last_login_at = now();
  await user.save();
  const token = signToken(user);
  setAuthCookie(res, token);
  await logAktivitas(req, 'login', null, user.id);
  res.json({ token, user: publicUser(user, user.anggota) });
}));

router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', authenticate, asyncHandler(async (req, res) => {
  const a = req.user.anggota_id ? await Anggota.findByPk(req.user.anggota_id) : null;
  res.json({ user: publicUser(req.user, a) });
}));

router.post('/change-password', authenticate, asyncHandler(async (req, res) => {
  const { old_password: oldPw, new_password: newPw } = req.body || {};
  if (!newPw || String(newPw).length < 6) throw new HttpError(400, 'Password baru minimal 6 karakter');
  const user = await User.findByPk(req.user.id);
  if (!await bcrypt.compare(String(oldPw || ''), user.password_hash)) throw new HttpError(400, 'Password lama salah');
  user.password_hash = await bcrypt.hash(String(newPw), 10);
  await user.save();
  await logAktivitas(req, 'ganti_password');
  res.json({ ok: true, message: 'Password berhasil diubah' });
}));

module.exports = router;
