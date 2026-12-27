# HadirKang-Tubes-AI

Pengembangan Aplikasi sistem dan pengelolaan data presensi berbasis face recognition untuk Tugas Besar matakuliah AI.

---

# Hadir Kang — Aplikasi Presensi Wajah Cerdas

Decoupled microservices: **Frontend** (HTML/CSS/Vanilla JS) ⇄ **Backend Node.js + Express** (API gateway, JWT/RBAC, jam server) ⇄ **AI Service Python FastAPI** (YuNet → SFace → KNN) + **MySQL 8**.

```
Browser (kamera, canvas) ──HTTP──▶ Node.js :3000 ──REST internal (X-Internal-Key)──▶ FastAPI :8000
                                     │  ├─ JWT + bcrypt, RBAC admin/anggota          ├─ YuNet (deteksi + 5 landmark)
                                     │  ├─ jam server = sumber waktu tunggal          ├─ quality check (ukuran, Laplacian)
                                     │  ├─ konfirmasi 3 frame, snapshot bukti         ├─ SFace align 112×112 → 128-d L2
                                     │  ├─ impor/ekspor Excel & PDF                   ├─ KNN (euclidean, weights=distance)
                                     ▼  └─ auto-tutup sesi → izin/sakit/alpa          ├─ liveness (tantangan toleh/yaw)
                                   MySQL 8 (7 tabel)                                  └─ evaluate_model.py (FAR/FRR/EER…)
```

## Struktur Direktori
```
hadir-kang/
├── database/schema.sql                 # 7 tabel: users, anggota, face_embeddings, sesi_presensi, kehadiran, izin, log_aktivitas
├── ai-service-python/
│   ├── app/config.py                   # konfigurasi (.env)
│   ├── app/vision.py                   # YuNet, quality check, SFace align & embed
│   ├── app/classifier.py               # KNN + threshold rejection, persist knn.pkl
│   ├── app/liveness.py                 # anti-spoofing berbasis tantangan yaw
│   ├── app/main.py                     # FastAPI: /extract /train /recognize /evaluate /config
│   ├── evaluate_model.py               # skrip evaluasi kuantitatif (CLI & dipanggil API)
│   ├── download_models.py              # unduh yunet.onnx & sface.onnx
│   ├── dataset/{gallery,validation,impostor}/
│   ├── models/  reports/  requirements.txt  .env.example
├── backend-node/
│   ├── src/server.js  src/seed.js
│   ├── src/config/  src/models/  src/middleware/  src/services/  src/routes/  src/utils/
│   ├── uploads/{wajah,izin,snapshots}/
│   └── package.json  .env.example
└── frontend/                           # disajikan oleh Express di http://localhost:3000
    ├── index.html (login)  css/styles.css  js/core.js  js/camera.js  js/pages/*.js
    ├── admin/{dashboard,kamera,rekap,anggota,izin,evaluasi}.html
    └── anggota/index.html
```

## Prasyarat
- **Python 3.11**, **Node.js ≥ 18** (disarankan 20 LTS), **MySQL 8**
- Webcam; browser Chrome/Edge/Firefox terbaru. Kamera hanya bisa diakses di `http://localhost` atau HTTPS.

## Instalasi & Menjalankan (3 terminal)

### 1) Database
```bash
mysql -u root -p < database/schema.sql
```

### 2) AI Service (terminal 1)
```bash
cd ai-service-python
python -m venv .venv
# Windows: .venv\Scripts\activate     Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env                  # Windows: copy .env.example .env
python download_models.py             # unduh models/yunet.onnx & models/sface.onnx
uvicorn app.main:app --host 127.0.0.1 --port 8000
```
Cek: buka `http://127.0.0.1:8000/health` → `"models_loaded": true`.

Jika unduhan gagal, unduh manual dari OpenCV Zoo lalu simpan dengan nama persis:
- `face_detection_yunet_2023mar.onnx` → `ai-service-python/models/yunet.onnx`
- `face_recognition_sface_2021dec.onnx` → `ai-service-python/models/sface.onnx`

(repo: https://github.com/opencv/opencv_zoo — folder `models/face_detection_yunet` dan `models/face_recognition_sface`)

### 3) Backend + Frontend (terminal 2)
```bash
cd backend-node
npm install
cp .env.example .env                  # isi DB_PASSWORD, JWT_SECRET; AI_INTERNAL_API_KEY harus sama dengan AI service
npm run seed                          # opsional: admin + 3 anggota contoh + 1 sesi demo hari ini
npm start
```
Buka **http://localhost:3000** → login `admin` / `admin123` (ubah di `.env`).
Login anggota contoh: username = password = nomor induk (mis. `2201001`).

> Windows: jika `npm install` gagal membangun `bcrypt`, jalankan `npm install --global windows-build-tools` atau gunakan Node LTS terbaru (bcrypt menyediakan prebuilt binary).

## Alur Pemakaian
1. **Anggota & Wajah** → tambah anggota / **Impor Excel** (unduh template) → tombol **Wajah**: centang persetujuan biometrik, klik **Mulai Rekam Cepat** untuk mengumpulkan minimal **50 gambar grayscale** (target default 50, maksimal 100) dalam beberapa detik sambil menggerakkan kepala perlahan (frame otomatis ditolak bila tidak ada wajah, >1 wajah, <100×100 px, atau buram; dataset disimpan kecil di `uploads/wajah/<id_anggota>/*.jpg`) → **Simpan & Latih Ulang KNN**.
2. **Dashboard & Sesi** → buat sesi (jam mulai, batas terlambat, jam selesai — semuanya jam server).
3. **Kamera Presensi** → pilih sesi → **Mulai Kamera**. Status: *Mencari wajah… → Wajah terdeteksi → Dikenali: Nama (Konfirmasi frame x/3) → Tercatat: Hadir/Terlambat* atau *Tidak Dikenali / Spoofing Terdeteksi*. Aktifkan toggle **Liveness** untuk tantangan toleh kepala.
4. **Presensi Manual** bila kamera/pencahayaan bermasalah.
5. **Tutup Sesi** (atau otomatis saat lewat jam selesai) → anggota yang belum tercatat diisi izin/sakit (pengajuan disetujui) atau alpa.
6. **Rekap Kehadiran** → snapshot bukti, jarak KNN, kemiripan, metode; ekspor **Excel / PDF**.
7. Anggota login di HP → lihat riwayat, ajukan izin/sakit (PDF/JPG/PNG ≤ 2MB).

## Evaluasi & Kalibrasi Model (Validasi Kuantitatif)

### Menyiapkan dataset validasi (terpisah dari enrollment)
```
ai-service-python/dataset/
  gallery/<label>/*.jpg      5–10 foto per orang (meniru enrollment)
  validation/<label>/*.jpg   foto LAIN orang yang sama (hari/sesi berbeda) → probe genuine
  impostor/*.jpg             orang yang TIDAK ada di gallery → probe impostor (untuk FAR)
```
Rekomendasi minimum: ≥10 identitas, ≥5 foto validasi/identitas, **≥100 foto impostor** (agar FAR 1% bermakna: 1 false accept = 1%). Foto identik byte-per-byte dengan galeri otomatis dikeluarkan (anti data-leakage).

### Menjalankan
- **Dashboard** → menu **Evaluasi Model AI** → **Jalankan Evaluasi**, atau
- **CLI**:
```bash
cd ai-service-python
python evaluate_model.py --dataset dataset --k 1 3 5 7 --thr-min 0.60 --thr-max 1.20 --thr-step 0.05
# --gallery-source model  → galeri = knn.pkl hasil enrollment (folder validation/<id_anggota>)
# --apply                 → terapkan k & threshold optimal ke knn.pkl
```

### Metrik yang dihasilkan
| Metrik | Definisi | Target |
|---|---|---|
| Rank-1 Identification Accuracy | probe genuine yang label tetangga KNN-nya benar (closed-set) | ≥ 95% |
| FAR | impostor yang diterima (jarak ≤ threshold) / total impostor | **< 1%** |
| FRR | genuine yang ditolak (termasuk gagal deteksi/FTA) / total genuine | – |
| TAR, misidentification, open-set accuracy | pelengkap | – |
| EER | titik FAR = FRR (interpolasi linear) per k | – |
| Confusion matrix + precision/recall/F1 | di titik operasi optimal, kelas `unknown` untuk penolakan | – |
| Latensi CPU | mean/median/P95/max per tahap: YuNet, SFace align+embed, KNN | **< 1000 ms** |

Titik operasi optimal = **TAR maksimum (FRR minimum) dengan syarat FAR < 1%** di seluruh grid k × threshold. Laporan tersimpan di `ai-service-python/reports/` (JSON, Markdown, CSV grid, CSV confusion, PNG kurva FAR/FRR) dan dapat diunduh dari dashboard.

## Skenario Pengujian Validasi (untuk laporan akademik)
| No | Skenario | Langkah | Hasil yang diharapkan |
|---|---|---|---|
| 1 | Grid search & kalibrasi | Jalankan evaluasi k∈{1,3,5,7}, thr 0.60–1.20 | Tabel/kurva FAR-FRR, EER per k, rekomendasi k & threshold |
| 2 | Akurasi Rank-1 | Probe genuine pencahayaan ruang normal | ≥ 95% |
| 3 | FAR | ≥100 wajah impostor | < 1% pada threshold terpilih |
| 4 | FRR & kondisi sulit | Ulangi dengan subset gelap/backlight/kacamata (folder dataset terpisah) | FRR naik terukur; dokumentasikan |
| 5 | Latensi CPU | Laptop tanpa GPU, resize 640 px | Total rata-rata < 1000 ms (lihat juga kartu latensi di halaman kamera) |
| 6 | Konfirmasi 3 frame | Tampilkan wajah sekilas < 1 detik | Tidak tercatat (butuh 3 frame konsisten) |
| 7 | Quality gate enrollment | Foto buram / 2 wajah / wajah kecil | Frame ditolak dengan alasan spesifik |
| 8 | Liveness | Toggle aktif; uji foto cetak / layar HP | Tantangan gagal → "Spoofing Terdeteksi" |
| 9 | Jam server | Ubah jam laptop klien | Waktu & status presensi tetap mengikuti server |
| 10 | Tutup sesi otomatis | Setujui izin anggota A, jangan presensi B | A = izin/sakit, B = alpa |
| 11 | Presensi ganda | Wajah yang sama muncul lagi | "Sudah tercatat", tidak ada duplikat (unique key) |
| 12 | RBAC | Login anggota lalu akses `/api/anggota` | 403 Akses ditolak |

## Catatan Keamanan & Privasi
- Embedding & foto wajah hanya diproses setelah persetujuan biometrik dicentang; snapshot/wajah hanya bisa diakses admin.
- Ganti `JWT_SECRET`, `AI_INTERNAL_API_KEY`, dan password admin sebelum produksi; set `COOKIE_SECURE=true` di balik HTTPS.
- Liveness berbasis tantangan gerakan menaikkan biaya serangan foto, tetapi bukan pengganti PAD tersertifikasi (mis. serangan video replay masih mungkin) — sebutkan sebagai keterbatasan.

