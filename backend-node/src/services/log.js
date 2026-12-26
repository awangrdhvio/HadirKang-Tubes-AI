'use strict';
const { LogAktivitas } = require('../models');

async function logAktivitas(req, aksi, detail = null, userId = undefined) {
  try {
    await LogAktivitas.create({
      user_id: userId !== undefined ? userId : (req && req.user ? req.user.id : null),
      aksi,
      detail,
      ip_address: req ? (req.ip || '').slice(0, 45) : null,
    });
  } catch (err) {
    console.error('[log] gagal menulis log aktivitas:', err.message);
  }
}
module.exports = { logAktivitas };
