'use strict';
const { Op } = require('sequelize');
const { sequelize, SesiPresensi, Anggota, Kehadiran, Izin } = require('../models');
const { now, toDateTimeStr, toTimeStr } = require('../utils/time');
const config = require('../config');

function serializeSesi(s) {
  if (!s) return null;
  const n = now();
  const j = s.toJSON ? s.toJSON() : s;
  const mulai = new Date(j.jam_mulai);
  const selesai = new Date(j.jam_selesai);
  let fase = 'ditutup';
  if (j.status === 'dibuka') fase = n < mulai ? 'belum_mulai' : (n > selesai ? 'lewat_waktu' : 'berlangsung');
  return {
    id: j.id,
    nama_sesi: j.nama_sesi,
    tanggal: j.tanggal,
    jam_mulai: toDateTimeStr(mulai),
    batas_terlambat: toDateTimeStr(new Date(j.batas_terlambat)),
    jam_selesai: toDateTimeStr(selesai),
    jam_mulai_hm: toTimeStr(mulai).slice(0, 5),
    batas_terlambat_hm: toTimeStr(new Date(j.batas_terlambat)).slice(0, 5),
    jam_selesai_hm: toTimeStr(selesai).slice(0, 5),
    status: j.status,
    fase,
    ditutup_pada: j.ditutup_pada ? toDateTimeStr(new Date(j.ditutup_pada)) : null,
  };
}

/** Menentukan status hadir/terlambat murni dari jam server. */
function statusKehadiranSekarang(sesi, t = now()) {
  return t <= new Date(sesi.batas_terlambat) ? 'hadir' : 'terlambat';
}

/** Validasi sesi dapat menerima presensi pada jam server saat ini. */
function cekSesiTerbuka(sesi, t = now()) {
  if (!sesi) return { ok: false, alasan: 'Sesi tidak ditemukan' };
  if (sesi.status !== 'dibuka') return { ok: false, alasan: 'Sesi sudah ditutup' };
  if (t < new Date(sesi.jam_mulai)) return { ok: false, alasan: `Sesi belum dimulai (mulai ${toTimeStr(new Date(sesi.jam_mulai)).slice(0, 5)})` };
  if (t > new Date(sesi.jam_selesai)) return { ok: false, alasan: 'Di luar jam sesi (sudah berakhir)' };
  return { ok: true };
}

/**
 * Tutup sesi: anggota aktif yang belum tercatat diisi otomatis
 *  - 'izin' / 'sakit' bila tanggal sesi berada dalam pengajuan yang DISETUJUI
 *  - 'alpa' untuk sisanya.
 */
async function closeSession(sesiId, userId = null) {
  return sequelize.transaction(async (t) => {
    const sesi = await SesiPresensi.findByPk(sesiId, { transaction: t, lock: t.LOCK.UPDATE });
    if (!sesi) throw Object.assign(new Error('Sesi tidak ditemukan'), { status: 404 });
    if (sesi.status === 'ditutup') return { sesi, dibuat: { izin: 0, sakit: 0, alpa: 0 }, sudahDitutup: true };

    const anggota = await Anggota.findAll({ where: { status_aktif: true }, attributes: ['id'], transaction: t });
    const tercatat = new Set((await Kehadiran.findAll({ where: { sesi_id: sesi.id }, attributes: ['anggota_id'], transaction: t }))
      .map((k) => k.anggota_id));
    const izinAktif = await Izin.findAll({
      where: { status: 'disetujui', tanggal_mulai: { [Op.lte]: sesi.tanggal }, tanggal_selesai: { [Op.gte]: sesi.tanggal } },
      order: [['diproses_pada', 'DESC']],
      transaction: t,
    });
    const izinMap = new Map();
    for (const iz of izinAktif) if (!izinMap.has(iz.anggota_id)) izinMap.set(iz.anggota_id, iz);

    const rows = [];
    const dibuat = { izin: 0, sakit: 0, alpa: 0 };
    for (const a of anggota) {
      if (tercatat.has(a.id)) continue;
      const iz = izinMap.get(a.id);
      const status = iz ? iz.jenis : 'alpa';
      dibuat[status] += 1;
      rows.push({
        sesi_id: sesi.id, anggota_id: a.id, status, waktu_presensi: null, metode: 'otomatis',
        izin_id: iz ? iz.id : null,
        keterangan: iz ? `Pengajuan ${iz.jenis} #${iz.id} disetujui` : 'Tidak hadir hingga sesi ditutup',
        dicatat_oleh: userId,
      });
    }
    if (rows.length) await Kehadiran.bulkCreate(rows, { transaction: t });
    sesi.status = 'ditutup';
    sesi.ditutup_pada = now();
    sesi.ditutup_oleh = userId;
    await sesi.save({ transaction: t });
    return { sesi, dibuat, sudahDitutup: false };
  });
}

/** Penjadwal: tutup otomatis sesi yang melewati jam_selesai (berdasarkan jam server). */
function startAutoCloseScheduler() {
  const tick = async () => {
    try {
      const due = await SesiPresensi.findAll({ where: { status: 'dibuka', jam_selesai: { [Op.lt]: now() } } });
      for (const s of due) {
        const r = await closeSession(s.id, null);
        console.log(`[sesi] Sesi #${s.id} ditutup otomatis — izin:${r.dibuat.izin} sakit:${r.dibuat.sakit} alpa:${r.dibuat.alpa}`);
      }
    } catch (err) {
      console.error('[sesi] auto-close gagal:', err.message);
    }
  };
  setInterval(tick, config.autoCloseIntervalS * 1000).unref();
  tick();
}

module.exports = { serializeSesi, statusKehadiranSekarang, cekSesiTerbuka, closeSession, startAutoCloseScheduler };
