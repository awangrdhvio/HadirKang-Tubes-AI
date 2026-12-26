#!/usr/bin/env python3
"""Unduh model ONNX resmi OpenCV Zoo: YuNet (deteksi) & SFace (pengenalan)."""
import sys
import urllib.request
from pathlib import Path

MODELS = {
    "yunet.onnx": [
        "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    ],
    "sface.onnx": [
        "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
        "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    ],
}
MIN_BYTES = 100_000  # file pointer Git LFS hanya ~130 byte -> dianggap gagal

out_dir = Path(__file__).resolve().parent / "models"
out_dir.mkdir(exist_ok=True)
ok = True
for name, urls in MODELS.items():
    target = out_dir / name
    if target.exists() and target.stat().st_size > MIN_BYTES:
        print(f"[=] {name} sudah ada ({target.stat().st_size/1e6:.2f} MB)")
        continue
    for url in urls:
        try:
            print(f"[↓] {name} <- {url}")
            urllib.request.urlretrieve(url, target)
            size = target.stat().st_size
            if size > MIN_BYTES:
                print(f"[✓] {name} tersimpan ({size/1e6:.2f} MB)")
                break
            print(f"[!] ukuran {size} byte terlalu kecil (pointer LFS?), coba URL berikutnya")
        except Exception as exc:  # noqa: BLE001
            print(f"[x] gagal: {exc}")
    else:
        ok = False
        target.unlink(missing_ok=True)
        print(f"[x] {name} gagal diunduh. Unduh manual dari URL di atas, simpan sebagai models/{name}")
sys.exit(0 if ok else 1)
