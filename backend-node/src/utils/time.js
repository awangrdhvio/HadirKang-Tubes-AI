'use strict';
// Seluruh fungsi waktu memakai jam server Node.js (process.env.TZ diset di config).
const pad = (n) => String(n).padStart(2, '0');

const now = () => new Date();

const toDateStr = (d = now()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const toTimeStr = (d = now()) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

const toDateTimeStr = (d = now()) => (d ? `${toDateStr(d)} ${toTimeStr(d)}` : null);

/** Gabungkan 'YYYY-MM-DD' + 'HH:mm' (zona waktu server) menjadi Date. */
function combine(dateStr, timeStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr || '');
  if (!m || !t) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +t[1], +t[2], +(t[3] || 0), 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return false;
  const d = new Date(`${s}T00:00:00`);
  return !Number.isNaN(d.getTime()) && toDateStr(d) === s;
}

module.exports = { now, toDateStr, toTimeStr, toDateTimeStr, combine, isValidDateStr, pad };
