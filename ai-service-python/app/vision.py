"""Pipeline computer vision: deteksi YuNet, quality check, alignment & embedding SFace."""
from __future__ import annotations

import base64
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

import cv2
import numpy as np


# --------------------------------------------------------------------------- #
# Utilitas gambar
# --------------------------------------------------------------------------- #
def decode_image(data: str) -> np.ndarray:
    """Decode string base64 (boleh berawalan data URL) menjadi citra BGR."""
    if not data:
        raise ValueError("Data gambar kosong")
    if "," in data and data.strip().startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        raw = base64.b64decode(data, validate=False)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"Base64 tidak valid: {exc}") from exc
    img = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Format gambar tidak didukung / rusak")
    return img


def to_grayscale(img: np.ndarray) -> np.ndarray:
    """Konversi citra ke grayscale 1-channel (uint8) agar ukuran dataset kecil."""
    if img.ndim == 2:
        return img.copy()
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


def encode_jpeg_bytes(img: np.ndarray, quality: int = 85) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("Gagal meng-encode JPEG")
    return buf.tobytes()


def encode_jpeg_b64(img: np.ndarray, quality: int = 85) -> str:
    return base64.b64encode(encode_jpeg_bytes(img, quality)).decode("ascii")


def encode_grayscale_jpeg_b64(img: np.ndarray, quality: int = 75) -> tuple[str, int]:
    """Encode citra sebagai JPEG grayscale 1-channel; kembalikan (base64, ukuran_byte)."""
    raw = encode_jpeg_bytes(to_grayscale(img), quality)
    return base64.b64encode(raw).decode("ascii"), len(raw)


def read_image_file(path: Path) -> Optional[np.ndarray]:
    """Baca file gambar (mendukung path unicode di Windows)."""
    data = np.fromfile(str(path), dtype=np.uint8)
    if data.size == 0:
        return None
    return cv2.imdecode(data, cv2.IMREAD_COLOR)


def crop_with_margin(img: np.ndarray, bbox, margin: float = 0.35) -> np.ndarray:
    x, y, w, h = [int(round(v)) for v in bbox]
    mx, my = int(w * margin), int(h * margin)
    H, W = img.shape[:2]
    x1, y1 = max(0, x - mx), max(0, y - my)
    x2, y2 = min(W, x + w + mx), min(H, y + h + my)
    if x2 <= x1 or y2 <= y1:
        return img.copy()
    return img[y1:y2, x1:x2].copy()


# --------------------------------------------------------------------------- #
# Struktur data
# --------------------------------------------------------------------------- #
@dataclass
class DetectedFace:
    raw: np.ndarray                 # baris 15 elemen keluaran YuNet
    bbox: List[float]               # x, y, w, h
    landmarks: List[List[float]]    # 5 titik: mata kanan, mata kiri, hidung, mulut kanan, mulut kiri
    score: float

    @property
    def area(self) -> float:
        return self.bbox[2] * self.bbox[3]

    def to_dict(self) -> dict:
        return {
            "bbox": [round(v, 1) for v in self.bbox],
            "landmarks": [[round(p[0], 1), round(p[1], 1)] for p in self.landmarks],
            "score": round(self.score, 4),
        }


@dataclass
class QualityReport:
    width: int
    height: int
    sharpness: float
    brightness: float
    issues: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.issues

    def to_dict(self) -> dict:
        return {
            "face_width": self.width,
            "face_height": self.height,
            "sharpness": round(self.sharpness, 2),
            "brightness": round(self.brightness, 2),
            "ok": self.ok,
            "issues": self.issues,
            "warnings": self.warnings,
        }


# --------------------------------------------------------------------------- #
# Detektor YuNet
# --------------------------------------------------------------------------- #
class FaceDetector:
    def __init__(self, model_path: Path, score_threshold: float = 0.85,
                 nms_threshold: float = 0.3, top_k: int = 5000):
        if not Path(model_path).exists():
            raise FileNotFoundError(
                f"Model YuNet tidak ditemukan: {model_path}. Jalankan `python download_models.py`.")
        self._det = cv2.FaceDetectorYN.create(
            str(model_path), "", (320, 320), score_threshold, nms_threshold, top_k)
        self._lock = threading.Lock()

    def detect(self, img: np.ndarray) -> List[DetectedFace]:
        h, w = img.shape[:2]
        with self._lock:
            self._det.setInputSize((w, h))
            _, faces = self._det.detect(img)
        if faces is None:
            return []
        result = []
        for row in faces:
            row = np.asarray(row, dtype=np.float32)
            bbox = [float(v) for v in row[0:4]]
            lms = [[float(row[4 + 2 * i]), float(row[5 + 2 * i])] for i in range(5)]
            result.append(DetectedFace(raw=row, bbox=bbox, landmarks=lms, score=float(row[14])))
        result.sort(key=lambda f: f.area, reverse=True)
        return result


# --------------------------------------------------------------------------- #
# Quality check
# --------------------------------------------------------------------------- #
def assess_quality(img: np.ndarray, face: DetectedFace, min_size: int, blur_threshold: float,
                   min_brightness: float, max_brightness: float) -> QualityReport:
    x, y, w, h = [int(round(v)) for v in face.bbox]
    H, W = img.shape[:2]
    x1, y1, x2, y2 = max(0, x), max(0, y), min(W, x + w), min(H, y + h)
    roi = img[y1:y2, x1:x2]
    if roi.size == 0:
        return QualityReport(w, h, 0.0, 0.0, issues=["Area wajah di luar frame"])
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
    sharpness = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    brightness = float(gray.mean())
    rep = QualityReport(width=w, height=h, sharpness=sharpness, brightness=brightness)
    if w < min_size or h < min_size:
        rep.issues.append(f"Ukuran wajah terlalu kecil ({w}x{h} px, minimal {min_size}x{min_size} px)")
    if sharpness < blur_threshold:
        rep.issues.append(f"Gambar buram (ketajaman {sharpness:.1f} < {blur_threshold:.0f})")
    if brightness < min_brightness:
        rep.warnings.append("Pencahayaan kurang (terlalu gelap)")
    elif brightness > max_brightness:
        rep.warnings.append("Pencahayaan berlebih (terlalu terang)")
    return rep


# --------------------------------------------------------------------------- #
# Embedder SFace
# --------------------------------------------------------------------------- #
class FaceEmbedder:
    def __init__(self, model_path: Path):
        if not Path(model_path).exists():
            raise FileNotFoundError(
                f"Model SFace tidak ditemukan: {model_path}. Jalankan `python download_models.py`.")
        self._rec = cv2.FaceRecognizerSF.create(str(model_path), "")
        self._lock = threading.Lock()

    def align(self, img: np.ndarray, face: DetectedFace) -> np.ndarray:
        """Alignment + crop 112x112 berdasarkan 5 landmark YuNet."""
        with self._lock:
            return self._rec.alignCrop(img, face.raw.reshape(1, -1))

    def embed(self, aligned: np.ndarray) -> np.ndarray:
        """Vektor 128-d yang dinormalisasi L2 (mendukung input 1-channel grayscale maupun BGR)."""
        inp = cv2.cvtColor(aligned, cv2.COLOR_GRAY2BGR) if aligned.ndim == 2 else aligned
        with self._lock:
            feat = self._rec.feature(inp)
        vec = np.asarray(feat, dtype=np.float32).reshape(-1)
        norm = float(np.linalg.norm(vec))
        return vec / norm if norm > 0 else vec


# --------------------------------------------------------------------------- #
# Pipeline gabungan
# --------------------------------------------------------------------------- #
@dataclass
class PipelineResult:
    faces: List[DetectedFace]
    face: Optional[DetectedFace] = None
    quality: Optional[QualityReport] = None
    aligned: Optional[np.ndarray] = None
    embedding: Optional[np.ndarray] = None
    timings: dict = field(default_factory=dict)


class FacePipeline:
    def __init__(self, settings):
        self.settings = settings
        self.detector = FaceDetector(settings.yunet_path, settings.det_score_threshold,
                                     settings.det_nms_threshold, settings.det_top_k)
        self.embedder = FaceEmbedder(settings.sface_path)

    def run(self, img: np.ndarray, mode: str = "recognition", embed_even_if_bad: bool = False) -> PipelineResult:
        """mode = 'enrollment' (aturan ketat) atau 'recognition'."""
        s = self.settings
        t0 = time.perf_counter()
        faces = self.detector.detect(img)
        t1 = time.perf_counter()
        res = PipelineResult(faces=faces, timings={"detect_ms": (t1 - t0) * 1000.0})
        if not faces:
            return res
        face = faces[0]  # wajah terbesar
        res.face = face
        if mode == "enrollment":
            res.quality = assess_quality(img, face, s.enroll_min_face, s.enroll_blur_threshold,
                                         s.min_brightness, s.max_brightness)
        else:
            res.quality = assess_quality(img, face, s.recog_min_face, s.recog_blur_threshold,
                                         s.min_brightness, s.max_brightness)
        if res.quality.ok or embed_even_if_bad:
            t2 = time.perf_counter()
            aligned = self.embedder.align(img, face)
            if getattr(s, "grayscale_mode", True):
                aligned = to_grayscale(aligned)
            res.aligned = aligned
            res.embedding = self.embedder.embed(aligned)
            res.timings["align_embed_ms"] = (time.perf_counter() - t2) * 1000.0
        return res
