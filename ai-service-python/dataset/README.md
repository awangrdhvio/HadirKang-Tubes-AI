# Dataset Validasi (TERPISAH dari data enrollment)

```
dataset/
  gallery/<label>/*.jpg     5–10 foto per orang (meniru enrollment)
  validation/<label>/*.jpg  foto LAIN dari orang yang sama (hari/sesi berbeda)
  impostor/*.jpg            wajah orang yang TIDAK ada di gallery (untuk FAR)
```

- `<label>` bebas (mis. `001_budi`). Jika memakai `--gallery-source model`
  (galeri = hasil enrollment aplikasi), `<label>` harus = ID anggota di database.
- Rekomendasi minimum untuk uji akademik: ≥10 identitas, ≥5 foto validasi/identitas,
  ≥100 foto impostor (agar FAR 1% bermakna secara statistik: 1 false accept = 1%).
- Gambar yang identik byte-per-byte dengan galeri otomatis dikeluarkan (anti data leakage).
