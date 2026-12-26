'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const { User } = require('../models');

const COOKIE = 'hk_token';

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, anggota_id: user.anggota_id }, config.jwt.secret, { expiresIn: config.jwt.expires });
}

function setAuthCookie(res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: config.jwt.cookieSecure, maxAge: 12 * 3600 * 1000, path: '/',
  });
}

async function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : (req.cookies && req.cookies[COOKIE]);
    if (!token) return res.status(401).json({ message: 'Silakan login terlebih dahulu' });
    const payload = jwt.verify(token, config.jwt.secret);
    const user = await User.findByPk(payload.sub, { attributes: ['id', 'username', 'role', 'anggota_id', 'is_active'] });
    if (!user || !user.is_active) return res.status(401).json({ message: 'Akun tidak aktif' });
    req.user = user.toJSON();
    return next();
  } catch (err) {
    return res.status(401).json({ message: 'Sesi login tidak valid / kedaluwarsa' });
  }
}

/** RBAC: authorize('admin') atau authorize('admin','anggota') */
const authorize = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'Akses ditolak untuk peran ini' });
  }
  return next();
};

module.exports = { authenticate, authorize, signToken, setAuthCookie, COOKIE };
