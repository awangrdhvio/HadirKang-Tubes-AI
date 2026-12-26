'use strict';
const { Sequelize, DataTypes } = require('sequelize');
const config = require('../config');

const sequelize = new Sequelize(config.db.name, config.db.user, config.db.password, {
  host: config.db.host,
  port: config.db.port,
  dialect: 'mysql',
  timezone: config.db.timezone,
  logging: false,
  pool: { max: 10, min: 0, idle: 10000 },
});

const base = (extra = {}) => ({
  freezeTableName: true,
  underscored: true,
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  ...extra,
});

const Anggota = sequelize.define('anggota', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  nomor_induk: { type: DataTypes.STRING(32), allowNull: false, unique: true },
  nama: { type: DataTypes.STRING(120), allowNull: false },
  email: { type: DataTypes.STRING(120), allowNull: true },
  unit: { type: DataTypes.STRING(120), allowNull: true },
  no_hp: { type: DataTypes.STRING(20), allowNull: true },
  persetujuan_biometrik: { type: DataTypes.BOOLEAN, defaultValue: false },
  tanggal_persetujuan: { type: DataTypes.DATE, allowNull: true },
  status_aktif: { type: DataTypes.BOOLEAN, defaultValue: true },
}, base());

const User = sequelize.define('users', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  username: { type: DataTypes.STRING(64), allowNull: false, unique: true },
  password_hash: { type: DataTypes.STRING(100), allowNull: false },
  role: { type: DataTypes.ENUM('admin', 'anggota'), allowNull: false, defaultValue: 'anggota' },
  anggota_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
  is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
  last_login_at: { type: DataTypes.DATE, allowNull: true },
}, base());

const FaceEmbedding = sequelize.define('face_embeddings', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  anggota_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  embedding: { type: DataTypes.JSON, allowNull: false },
  image_path: { type: DataTypes.STRING(255) },
  sharpness: { type: DataTypes.FLOAT },
  face_width: { type: DataTypes.SMALLINT },
  face_height: { type: DataTypes.SMALLINT },
}, base({ updatedAt: false }));

const SesiPresensi = sequelize.define('sesi_presensi', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  nama_sesi: { type: DataTypes.STRING(150), allowNull: false },
  tanggal: { type: DataTypes.DATEONLY, allowNull: false },
  jam_mulai: { type: DataTypes.DATE, allowNull: false },
  batas_terlambat: { type: DataTypes.DATE, allowNull: false },
  jam_selesai: { type: DataTypes.DATE, allowNull: false },
  status: { type: DataTypes.ENUM('dibuka', 'ditutup'), defaultValue: 'dibuka' },
  dibuat_oleh: { type: DataTypes.INTEGER.UNSIGNED },
  ditutup_oleh: { type: DataTypes.INTEGER.UNSIGNED },
  ditutup_pada: { type: DataTypes.DATE },
}, base());

const Kehadiran = sequelize.define('kehadiran', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  sesi_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  anggota_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  status: { type: DataTypes.ENUM('hadir', 'terlambat', 'izin', 'sakit', 'alpa'), allowNull: false },
  waktu_presensi: { type: DataTypes.DATE },
  metode: { type: DataTypes.ENUM('wajah', 'manual', 'otomatis'), allowNull: false },
  jarak: { type: DataTypes.FLOAT },
  skor_kemiripan: { type: DataTypes.FLOAT },
  liveness_lolos: { type: DataTypes.BOOLEAN },
  snapshot_path: { type: DataTypes.STRING(255) },
  izin_id: { type: DataTypes.INTEGER.UNSIGNED },
  keterangan: { type: DataTypes.STRING(255) },
  dicatat_oleh: { type: DataTypes.INTEGER.UNSIGNED },
}, base());

const Izin = sequelize.define('izin', {
  id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
  anggota_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
  jenis: { type: DataTypes.ENUM('izin', 'sakit'), allowNull: false },
  tanggal_mulai: { type: DataTypes.DATEONLY, allowNull: false },
  tanggal_selesai: { type: DataTypes.DATEONLY, allowNull: false },
  alasan: { type: DataTypes.TEXT, allowNull: false },
  file_path: { type: DataTypes.STRING(255) },
  file_mime: { type: DataTypes.STRING(60) },
  status: { type: DataTypes.ENUM('menunggu', 'disetujui', 'ditolak'), defaultValue: 'menunggu' },
  catatan_admin: { type: DataTypes.STRING(255) },
  diproses_oleh: { type: DataTypes.INTEGER.UNSIGNED },
  diproses_pada: { type: DataTypes.DATE },
}, base());

const LogAktivitas = sequelize.define('log_aktivitas', {
  id: { type: DataTypes.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
  user_id: { type: DataTypes.INTEGER.UNSIGNED },
  aksi: { type: DataTypes.STRING(60), allowNull: false },
  detail: { type: DataTypes.JSON },
  ip_address: { type: DataTypes.STRING(45) },
}, base({ updatedAt: false }));

// ---- Relasi ----
Anggota.hasOne(User, { foreignKey: 'anggota_id', as: 'akun' });
User.belongsTo(Anggota, { foreignKey: 'anggota_id', as: 'anggota' });
Anggota.hasMany(FaceEmbedding, { foreignKey: 'anggota_id', as: 'wajah' });
FaceEmbedding.belongsTo(Anggota, { foreignKey: 'anggota_id', as: 'anggota' });
SesiPresensi.hasMany(Kehadiran, { foreignKey: 'sesi_id', as: 'kehadiran' });
Kehadiran.belongsTo(SesiPresensi, { foreignKey: 'sesi_id', as: 'sesi' });
Anggota.hasMany(Kehadiran, { foreignKey: 'anggota_id', as: 'kehadiran' });
Kehadiran.belongsTo(Anggota, { foreignKey: 'anggota_id', as: 'anggota' });
Anggota.hasMany(Izin, { foreignKey: 'anggota_id', as: 'izin' });
Izin.belongsTo(Anggota, { foreignKey: 'anggota_id', as: 'anggota' });
LogAktivitas.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

module.exports = { sequelize, Sequelize, Anggota, User, FaceEmbedding, SesiPresensi, Kehadiran, Izin, LogAktivitas };
