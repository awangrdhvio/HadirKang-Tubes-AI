"""FastAPI — AI & Computer Vision Microservice Hadir Kang.

Jalankan:  uvicorn app.main:app --host 127.0.0.1 --port 8000
Semua endpoint (kecuali /health) wajib header `X-Internal-Key` = AI_INTERNAL_API_KEY.
"""
from __future__ import annotations

import sys
import threading
import time
from pathlib import Path
from typing import List, Optional

import numpy as np
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.classifier import KnnFaceClassifier  # noqa: E402
from app.config import settings  # noqa: E402
from app.liveness import LivenessTracker  # noqa: E402
from app.vision import (  # noqa: E402
    FacePipeline,
    crop_with_margin,
    decode_image,
    encode_grayscale_jpeg_b64,
    encode_jpeg_b64,
    encode_jpeg_bytes,
)

app = FastAPI(title="Hadir Kang AI Service", version="1.1.0")

classifier = KnnFaceClassifier(
    settings.knn_path, settings.knn_k, settings.distance_threshold, grayscale=settings.grayscale_mode
)
liveness = LivenessTracker(settings.liveness_timeout_s, settings.liveness_yaw_turn, settings.liveness_yaw_front)
_pipeline: Optional[FacePipeline] = None
_pipeline_error: Optional[str] = None
_eval_lock = threading.Lock()


def get_pipeline() -> FacePipeline:
    global _pipeline, _pipeline_error
    if _pipeline is None:
        try:
            _pipeline = FacePipeline(settings)
            _pipeline_error = None
        except Exception as exc:  # noqa: BLE001
            _pipeline_error = str(exc)
            raise HTTPException(status_code=503, detail=f"Model CV belum siap: {exc}") from exc
    return _pipeline


def require_key(x_internal_key: Optional[str] = Header(default=None)) -> None:
    if x_internal_key != settings.api_key:
        raise HTTPException(status_code=401, detail="Internal API key tidak valid")


@app.on_event("startup")
def _startup() -> None:
    try:
        get_pipeline()
    except HTTPException:
        pass  # dilaporkan lewat /health


# --------------------------------------------------------------------------- #
# Skema request
# --------------------------------------------------------------------------- #
class ExtractRequest(BaseModel):
    images: List[str] = Field(..., min_length=1, max_length=100)
    exclude_label: Optional[str] = None
    mode: str = "enrollment"
    check_duplicate: bool = True


class TrainItem(BaseModel):
    label: str
    vector: List[float] = Field(..., min_length=128, max_length=128)


class TrainRequest(BaseModel):
    items: List[TrainItem]
    k: Optional[int] = Field(default=None, ge=1, le=25)
    threshold: Optional[float] = Field(default=None, gt=0, le=2.0)


class RecognizeRequest(BaseModel):
    image: str
    liveness: bool = False
    liveness_token: Optional[str] = None
    threshold: Optional[float] = Field(default=None, gt=0, le=2.0)
    return_snapshot: bool = True


class ConfigRequest(BaseModel):
    k: Optional[int] = Field(default=None, ge=1, le=25)
    threshold: Optional[float] = Field(default=None, gt=0, le=2.0)


class EvaluateRequest(BaseModel):
    k_values: List[int] = Field(default_factory=lambda: [1, 3, 5, 7])
    thr_min: float = Field(default=0.60, gt=0, le=2.0)
    thr_max: float = Field(default=1.20, gt=0, le=2.0)
    thr_step: float = Field(default=0.05, gt=0.001, le=0.5)
    gallery_source: str = Field(default="dataset", pattern="^(dataset|model)$")
    resize_width: int = Field(default=640, ge=0, le=4000)


class LivenessResetRequest(BaseModel):
    token: Optional[str] = None


# --------------------------------------------------------------------------- #
# Endpoint
# --------------------------------------------------------------------------- #
@app.get("/health")
def health() -> dict:
    ready = _pipeline is not None
    return {
        "status": "ok" if ready else "degraded",
        "models_loaded": ready,
        "model_error": _pipeline_error,
        "yunet": str(settings.yunet_path), "sface": str(settings.sface_path),
        "knn": classifier.info(),
        "server_time": time.strftime("%Y-%m-%d %H:%M:%S"),
    }


@app.get("/config", dependencies=[Depends(require_key)])
def get_config() -> dict:
    return {
        "knn": classifier.info(),
        "dataset": {
            "grayscale_mode": settings.grayscale_mode,
            "jpeg_quality": settings.dataset_jpeg_quality,
            "min_samples": settings.enroll_min_samples,
            "max_samples": settings.enroll_max_samples,
        },
        "quality": {
            "enroll_min_face": settings.enroll_min_face, "enroll_blur_threshold": settings.enroll_blur_threshold,
            "recog_min_face": settings.recog_min_face, "recog_blur_threshold": settings.recog_blur_threshold,
        },
        "liveness": {"timeout_s": settings.liveness_timeout_s, "yaw_turn": settings.liveness_yaw_turn},
    }


@app.post("/config", dependencies=[Depends(require_key)])
def set_config(req: ConfigRequest) -> dict:
    return {"knn": classifier.set_params(k=req.k, threshold=req.threshold)}


@app.post("/extract", dependencies=[Depends(require_key)])
def extract(req: ExtractRequest) -> dict:
    """Validasi kualitas + ekstraksi embedding untuk enrollment."""
    pipe = get_pipeline()
    results = []
    for idx, b64 in enumerate(req.images):
        item = {"index": idx, "accepted": False, "reasons": [], "warnings": []}
        try:
            img = decode_image(b64)
        except ValueError as exc:
            item["reasons"].append(str(exc))
            results.append(item)
            continue
        res = pipe.run(img, mode="enrollment" if req.mode == "enrollment" else "recognition")
        item["faces_count"] = len(res.faces)
        if not res.faces:
            item["reasons"].append("Wajah tidak terdeteksi")
        elif len(res.faces) > 1:
            item["reasons"].append(f"Terdeteksi {len(res.faces)} wajah — hanya boleh 1 wajah")
        if res.quality is not None:
            item["quality"] = res.quality.to_dict()
            item["reasons"].extend(res.quality.issues)
            item["warnings"].extend(res.quality.warnings)
        if res.face is not None:
            item["face"] = res.face.to_dict()
        if not item["reasons"] and res.embedding is not None:
            item["accepted"] = True
            item["embedding"] = [float(v) for v in res.embedding]
            if settings.grayscale_mode:
                aligned_b64, aligned_bytes = encode_grayscale_jpeg_b64(res.aligned, settings.dataset_jpeg_quality)
                item["grayscale"] = True
            else:
                raw_bytes = encode_jpeg_bytes(res.aligned, settings.dataset_jpeg_quality)
                import base64
                aligned_b64, aligned_bytes = base64.b64encode(raw_bytes).decode("ascii"), len(raw_bytes)
                item["grayscale"] = False
            item["aligned_jpeg"] = aligned_b64
            item["aligned_bytes"] = aligned_bytes
            if req.exclude_label and req.check_duplicate:
                other = classifier.nearest_other(res.embedding, req.exclude_label)
                if other and other["distance"] <= classifier.threshold:
                    item["warnings"].append(
                        f"Mirip dengan anggota ID {other['label']} (jarak {other['distance']}) — pastikan tidak duplikat")
                item["nearest_other"] = other
        item["timings"] = {k: round(v, 2) for k, v in res.timings.items()}
        results.append(item)
    return {"results": results, "accepted": sum(1 for r in results if r["accepted"])}


@app.post("/train", dependencies=[Depends(require_key)])
def train(req: TrainRequest) -> dict:
    X = np.asarray([it.vector for it in req.items], dtype=np.float32).reshape(-1, 128)
    y = [it.label for it in req.items]
    t0 = time.perf_counter()
    info = classifier.train(X, y, k=req.k, threshold=req.threshold)
    return {"knn": info, "train_ms": round((time.perf_counter() - t0) * 1000, 2)}


@app.post("/recognize", dependencies=[Depends(require_key)])
def recognize(req: RecognizeRequest) -> dict:
    t_start = time.perf_counter()
    pipe = get_pipeline()
    try:
        img = decode_image(req.image)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    H, W = img.shape[:2]
    res = pipe.run(img, mode="recognition")
    out = {
        "image_size": [W, H], "faces_count": len(res.faces),
        "face": res.face.to_dict() if res.face else None,
        "quality": res.quality.to_dict() if res.quality else None,
        "match": None, "liveness": None, "snapshot": None,
        "timings": {k: round(v, 2) for k, v in res.timings.items()},
    }
    if res.embedding is not None:
        match = classifier.predict(res.embedding, req.threshold)
        out["timings"]["knn_ms"] = round(match.pop("knn_ms"), 3)
        out["match"] = match
        if req.liveness:
            out["liveness"] = liveness.update(req.liveness_token, res.face.landmarks,
                                              match["candidate"] if match.get("accepted") else None)
        if match.get("accepted") and req.return_snapshot:
            out["snapshot"] = encode_jpeg_b64(crop_with_margin(img, res.face.bbox), 85)
    elif req.liveness and req.liveness_token:
        out["liveness"] = liveness.update(req.liveness_token, None, None)
    out["timings"]["total_ms"] = round((time.perf_counter() - t_start) * 1000, 2)
    return out


@app.post("/liveness/reset", dependencies=[Depends(require_key)])
def liveness_reset(req: LivenessResetRequest) -> dict:
    liveness.reset(req.token)
    return {"ok": True}


@app.post("/evaluate", dependencies=[Depends(require_key)])
def evaluate(req: EvaluateRequest) -> dict:
    from evaluate_model import run_evaluation

    if req.thr_max <= req.thr_min:
        raise HTTPException(status_code=400, detail="thr_max harus > thr_min")
    if not _eval_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="Evaluasi lain sedang berjalan")
    try:
        logs: List[str] = []
        report = run_evaluation(settings.dataset_dir, req.k_values, req.thr_min, req.thr_max, req.thr_step,
                                gallery_source=req.gallery_source, pipeline=get_pipeline(),
                                classifier=classifier, resize_width=req.resize_width or None,
                                out_dir=settings.reports_dir, log=logs.append)
        report["logs"] = logs
        return report
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        _eval_lock.release()


@app.get("/evaluate/latest", dependencies=[Depends(require_key)])
def evaluate_latest() -> FileResponse:
    p = settings.reports_dir / "latest.json"
    if not p.exists():
        raise HTTPException(status_code=404, detail="Belum ada laporan evaluasi")
    return FileResponse(p, media_type="application/json")


@app.get("/evaluate/report/{fmt}", dependencies=[Depends(require_key)])
def evaluate_report(fmt: str) -> FileResponse:
    names = {"json": ("latest.json", "application/json"), "md": ("latest.md", "text/markdown"),
             "csv": ("latest_grid.csv", "text/csv"), "confusion": ("latest_confusion.csv", "text/csv"),
             "png": ("latest_far_frr.png", "image/png")}
    if fmt not in names:
        raise HTTPException(status_code=400, detail="Format tidak dikenal")
    name, media = names[fmt]
    p = settings.reports_dir / name
    if not p.exists():
        raise HTTPException(status_code=404, detail="Laporan belum tersedia")
    return FileResponse(p, media_type=media, filename=f"evaluasi_hadir_kang_{name}")


@app.get("/dataset/summary", dependencies=[Depends(require_key)])
def dataset_summary() -> dict:
    from evaluate_model import list_images, list_labeled
    d = settings.dataset_dir
    gal, val = list_labeled(d / "gallery"), list_labeled(d / "validation")
    return {"dataset_dir": str(d), "gallery_images": len(gal), "gallery_identities": len({l for _, l in gal}),
            "validation_images": len(val), "validation_identities": len({l for _, l in val}),
            "impostor_images": len(list_images(d / "impostor"))}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host=settings.host, port=settings.port, reload=False)
