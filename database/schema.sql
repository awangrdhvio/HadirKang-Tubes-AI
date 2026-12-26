-- =====================================================================
-- Hadir Kang — Skema Database MySQL 8
-- Jalankan:  mysql -u root -p < database/schema.sql
-- =====================================================================
CREATE DATABASE IF NOT EXISTS hadir_kang
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE hadir_kang;

SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS log_aktivitas, izin, kehadiran, sesi_presensi, face_embeddings, users, anggota;
SET FOREIGN_KEY_CHECKS = 1;

-- ---------------------------------------------------------------------
-- 1. anggota : data master anggota (mahasiswa / karyawan)
-- ---------------------------------------------------------------------
CREATE TABLE anggota (
  id                     INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nomor_induk            VARCHAR(32)  NOT NULL,             -- NIK / NIM
  nama                   VARCHAR(120) NOT NULL,
  email                  VARCHAR(120) NULL,
  unit                   VARCHAR(120) NULL,                 -- kelas / divisi / jabatan
  no_hp                  VARCHAR(20)  NULL,
  persetujuan_biometrik  TINYINT(1)   NOT NULL DEFAULT 0,   -- consent privasi data biometrik
  tanggal_persetujuan    DATETIME     NULL,
  status_aktif           TINYINT(1)   NOT NULL DEFAULT 1,
  created_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at             DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_anggota_nomor_induk (nomor_induk),
  KEY idx_anggota_nama (nama)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 2. users : akun login + RBAC (admin / anggota)
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username       VARCHAR(64)  NOT NULL,
  password_hash  VARCHAR(100) NOT NULL,                     -- bcrypt
  role           ENUM('admin','anggota') NOT NULL DEFAULT 'anggota',
  anggota_id     INT UNSIGNED NULL,
  is_active      TINYINT(1)   NOT NULL DEFAULT 1,
  last_login_at  DATETIME     NULL,
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_anggota (anggota_id),
  CONSTRAINT fk_users_anggota FOREIGN KEY (anggota_id) REFERENCES anggota(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 3. face_embeddings : vektor SFace 128-d (L2-normalized) per pose
-- ---------------------------------------------------------------------
CREATE TABLE face_embeddings (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  anggota_id  INT UNSIGNED NOT NULL,
  embedding   JSON         NOT NULL,                        -- array 128 float
  image_path  VARCHAR(255) NULL,                            -- uploads/wajah/<file>.jpg (aligned 112x112)
  sharpness   FLOAT        NULL,                            -- Variance of Laplacian
  face_width  SMALLINT     NULL,
  face_height SMALLINT     NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fe_anggota (anggota_id),
  CONSTRAINT fk_fe_anggota FOREIGN KEY (anggota_id) REFERENCES anggota(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 4. sesi_presensi : sesi absensi (waktu dari jam server Node.js)
-- ---------------------------------------------------------------------
CREATE TABLE sesi_presensi (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nama_sesi        VARCHAR(150) NOT NULL,
  tanggal          DATE         NOT NULL,
  jam_mulai        DATETIME     NOT NULL,
  batas_terlambat  DATETIME     NOT NULL,
  jam_selesai      DATETIME     NOT NULL,
  status           ENUM('dibuka','ditutup') NOT NULL DEFAULT 'dibuka',
  dibuat_oleh      INT UNSIGNED NULL,
  ditutup_oleh     INT UNSIGNED NULL,
  ditutup_pada     DATETIME     NULL,
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sesi_tanggal (tanggal),
  KEY idx_sesi_status (status),
  CONSTRAINT fk_sesi_dibuat FOREIGN KEY (dibuat_oleh) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_sesi_ditutup FOREIGN KEY (ditutup_oleh) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_sesi_waktu CHECK (jam_mulai <= batas_terlambat AND batas_terlambat <= jam_selesai)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 5. kehadiran : satu baris per anggota per sesi
-- ---------------------------------------------------------------------
CREATE TABLE kehadiran (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sesi_id         INT UNSIGNED NOT NULL,
  anggota_id      INT UNSIGNED NOT NULL,
  status          ENUM('hadir','terlambat','izin','sakit','alpa') NOT NULL,
  waktu_presensi  DATETIME     NULL,                        -- jam server
  metode          ENUM('wajah','manual','otomatis') NOT NULL,
  jarak           FLOAT        NULL,                        -- Euclidean distance KNN
  skor_kemiripan  FLOAT        NULL,                        -- cosine similarity (1 - d^2/2)
  liveness_lolos  TINYINT(1)   NULL,
  snapshot_path   VARCHAR(255) NULL,                        -- uploads/snapshots/<file>.jpg
  izin_id         INT UNSIGNED NULL,
  keterangan      VARCHAR(255) NULL,
  dicatat_oleh    INT UNSIGNED NULL,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kehadiran_sesi_anggota (sesi_id, anggota_id),
  KEY idx_kehadiran_anggota (anggota_id),
  CONSTRAINT fk_kh_sesi    FOREIGN KEY (sesi_id)    REFERENCES sesi_presensi(id) ON DELETE CASCADE,
  CONSTRAINT fk_kh_anggota FOREIGN KEY (anggota_id) REFERENCES anggota(id)       ON DELETE CASCADE,
  CONSTRAINT fk_kh_user    FOREIGN KEY (dicatat_oleh) REFERENCES users(id)       ON DELETE SET NULL
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------
-- 6. izin : pengajuan izin / sakit beserta lampiran
-- ---------------------------------------------------------------------
CREATE TABLE izin (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  anggota_id      INT UNSIGNED NOT NULL,
  jenis           ENUM('izin','sakit') NOT NULL,
  tanggal_mulai   DATE         NOT NULL,
  tanggal_selesai DATE         NOT NULL,
  alasan          TEXT         NOT NULL,
  file_path       VARCHAR(255) NULL,                        -- uploads/izin/<file>
  file_mime       VARCHAR(60)  NULL,
  status          ENUM('menunggu','disetujui','ditolak') NOT NULL DEFAULT 'menunggu',
  catatan_admin   VARCHAR(255) NULL,
  diproses_oleh   INT UNSIGNED NULL,
  diproses_pada   DATETIME     NULL,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_izin_anggota (anggota_id),
  KEY idx_izin_rentang (status, tanggal_mulai, tanggal_selesai),
  CONSTRAINT fk_izin_anggota FOREIGN KEY (anggota_id) REFERENCES anggota(id) ON DELETE CASCADE,
  CONSTRAINT fk_izin_admin   FOREIGN KEY (diproses_oleh) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_izin_tanggal CHECK (tanggal_mulai <= tanggal_selesai)
) ENGINE=InnoDB;

ALTER TABLE kehadiran
  ADD CONSTRAINT fk_kh_izin FOREIGN KEY (izin_id) REFERENCES izin(id) ON DELETE SET NULL;

-- ---------------------------------------------------------------------
-- 7. log_aktivitas : audit trail
-- ---------------------------------------------------------------------
CREATE TABLE log_aktivitas (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NULL,
  aksi        VARCHAR(60)  NOT NULL,
  detail      JSON         NULL,
  ip_address  VARCHAR(45)  NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_log_user (user_id),
  KEY idx_log_aksi (aksi, created_at),
  CONSTRAINT fk_log_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- Akun admin pertama TIDAK di-hardcode di sini: backend membuatnya otomatis saat start
-- dari ADMIN_USERNAME / ADMIN_PASSWORD di backend-node/.env (password di-hash bcrypt).
