'use strict';
/* Seed data demo: 1 admin (dari .env) + 3 anggota contoh + 1 sesi hari ini. Jalankan: npm run seed */
const config = require('./config');
const bcrypt = require('bcrypt');
const { sequelize, User, Anggota, SesiPresensi } = require('./models');
const { now, toDateStr, combine } = require('./utils/time');

(async () => {
  await sequelize.authenticate();
  if (!(await User.findOne({ where: { role: 'admin' } }))) {
    await User.create({ username: config.admin.username, password_hash: await bcrypt.hash(config.admin.password, 10), role: 'admin' });
  }
  const contoh = [
    { nomor_induk: '2201001', nama: 'Andi Pratama', unit: 'TI-3A', email: 'andi@contoh.ac.id' },
    { nomor_induk: '2201002', nama: 'Siti Rahmawati', unit: 'TI-3A', email: 'siti@contoh.ac.id' },
    { nomor_induk: '2201003', nama: 'Rizky Hidayat', unit: 'TI-3B', email: 'rizky@contoh.ac.id' },
  ];
  for (const c of contoh) {
    if (await Anggota.findOne({ where: { nomor_induk: c.nomor_induk } })) continue;
    const a = await Anggota.create(c);
    await User.create({ username: c.nomor_induk, password_hash: await bcrypt.hash(c.nomor_induk, 10), role: 'anggota', anggota_id: a.id });
  }
  const today = toDateStr(now());
  const n = now();
  const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const plus = (min) => new Date(n.getTime() + min * 60000);
  const endSameDay = plus(120).getDate() === n.getDate() ? plus(120) : combine(today, '23:59');
  const lateSameDay = plus(15) < endSameDay ? plus(15) : endSameDay;
  await SesiPresensi.create({ nama_sesi: 'Sesi Demo', tanggal: today, jam_mulai: combine(today, hm(n)), batas_terlambat: combine(today, hm(lateSameDay)), jam_selesai: combine(today, hm(endSameDay)) });
  console.log('Seed selesai. Login anggota: username = password = nomor induk (mis. 2201001).');
  await sequelize.close();
})().catch((e) => { console.error(e); process.exit(1); });
