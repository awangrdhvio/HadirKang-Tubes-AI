'use strict';
const express = require('express');
const config = require('../config');
const { toDateTimeStr } = require('../utils/time');

const router = express.Router();
// Endpoint sinkronisasi jam: klien menghitung offset terhadap jam server (single source of truth).
router.get('/', (req, res) => {
  const d = new Date();
  res.set('Cache-Control', 'no-store');
  res.json({ epoch_ms: d.getTime(), server_time: toDateTimeStr(d), timezone: config.timezone, utc_offset_min: -d.getTimezoneOffset() });
});
module.exports = router;
