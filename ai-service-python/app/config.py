"""Konfigurasi AI Service Hadir Kang (dibaca dari environment / file .env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv(path: Path) -> None:
    """Loader .env minimalis agar tidak wajib bergantung pada python-dotenv."""
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv(BASE_DIR / ".env")


def _f(name: str, default: float) -> float:
    return float(os.getenv(name, default))


def _i(name: str, default: int) -> int:
    return int(os.getenv(name, default))


def _path(name: str, default: str) -> Path:
    p = Path(os.getenv(name, default))
    return p if p.is_absolute() else (BASE_DIR / p).resolve()


@dataclass
class Settings:
    host: str = os.getenv("AI_HOST", "127.0.0.1")
    port: int = _i("AI_PORT", 8000)
    api_key: str = os.getenv("AI_INTERNAL_API_KEY", "ganti-dengan-kunci-rahasia-internal")

    yunet_path: Path = field(default_factory=lambda: _path("YUNET_MODEL", "models/yunet.onnx"))
    sface_path: Path = field(default_factory=lambda: _path("SFACE_MODEL", "models/sface.onnx"))
    knn_path: Path = field(default_factory=lambda: _path("KNN_MODEL", "models/knn.pkl"))
    reports_dir: Path = field(default_factory=lambda: _path("REPORTS_DIR", "reports"))
    dataset_dir: Path = field(default_factory=lambda: _path("DATASET_DIR", "dataset"))

    # Deteksi YuNet
    det_score_threshold: float = _f("DET_SCORE_THRESHOLD", 0.85)
    det_nms_threshold: float = _f("DET_NMS_THRESHOLD", 0.3)
    det_top_k: int = _i("DET_TOP_K", 5000)

    # Quality check
    enroll_min_face: int = _i("ENROLL_MIN_FACE_SIZE", 100)       # px, wajib >= 100x100
    enroll_blur_threshold: float = _f("ENROLL_BLUR_THRESHOLD", 40.0)  # Variance of Laplacian
    recog_min_face: int = _i("RECOG_MIN_FACE_SIZE", 60)
    recog_blur_threshold: float = _f("RECOG_BLUR_THRESHOLD", 40.0)
    min_brightness: float = _f("MIN_BRIGHTNESS", 60.0)
    max_brightness: float = _f("MAX_BRIGHTNESS", 210.0)

    # Dataset wajah grayscale & batas jumlah sampel
    grayscale_mode: bool = os.getenv("GRAYSCALE_MODE", "true").strip().lower() not in ("0", "false", "no")
    dataset_jpeg_quality: int = _i("DATASET_JPEG_QUALITY", 75)   # JPEG grayscale 112x112 (~2 KB/file)
    enroll_min_samples: int = _i("ENROLL_MIN_SAMPLES", 50)       # wajib minimal 50 gambar per wajah
    enroll_max_samples: int = _i("ENROLL_MAX_SAMPLES", 100)      # batas maksimal per wajah

    # KNN default (dapat dikalibrasi lewat evaluasi)
    knn_k: int = _i("KNN_K", 5)
    distance_threshold: float = _f("DISTANCE_THRESHOLD", 0.95)

    # Liveness
    liveness_timeout_s: float = _f("LIVENESS_TIMEOUT_S", 10.0)
    liveness_yaw_turn: float = _f("LIVENESS_YAW_TURN", 0.22)
    liveness_yaw_front: float = _f("LIVENESS_YAW_FRONT", 0.10)


settings = Settings()
settings.reports_dir.mkdir(parents=True, exist_ok=True)
settings.knn_path.parent.mkdir(parents=True, exist_ok=True)
