"""Klasifikasi identitas menggunakan KNN murni (Euclidean, weights='distance') + threshold rejection.

SFace hanya dipakai untuk ekstraksi vektor; keputusan identitas sepenuhnya oleh KNeighborsClassifier.
Aturan penolakan (open-set): jarak Euclidean ke tetangga terdekat yang berlabel sama dengan
prediksi KNN harus <= distance_threshold, jika tidak -> "unknown".
"""
from __future__ import annotations

import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Sequence

import joblib
import numpy as np
from sklearn.neighbors import KNeighborsClassifier

UNKNOWN = "unknown"


def distance_to_similarity(d: float) -> float:
    """Untuk vektor ber-norm 1: ||a-b||^2 = 2 - 2cos  ->  cos = 1 - d^2/2."""
    return float(1.0 - (d * d) / 2.0)


def build_knn(X: np.ndarray, y: Sequence[str], k: int) -> KNeighborsClassifier:
    k_eff = max(1, min(int(k), len(y)))
    clf = KNeighborsClassifier(n_neighbors=k_eff, metric="euclidean", weights="distance",
                               algorithm="auto")
    clf.fit(np.asarray(X, dtype=np.float32), np.asarray(y))
    return clf


def knn_predict_batch(clf: KNeighborsClassifier, X: np.ndarray,
                      train_y: np.ndarray) -> Dict[str, np.ndarray]:
    """Prediksi batch yang independen terhadap threshold.

    Mengembalikan label prediksi KNN, jarak tetangga terdekat ber-label prediksi
    (dipakai untuk rejection), jarak tetangga terdekat absolut, dan probabilitas vote.
    """
    X = np.asarray(X, dtype=np.float32)
    if X.ndim == 1:
        X = X.reshape(1, -1)
    dists, idxs = clf.kneighbors(X, n_neighbors=clf.n_neighbors, return_distance=True)
    pred = clf.predict(X)
    proba = clf.predict_proba(X)
    train_y = np.asarray(train_y)
    pred_dist = np.empty(len(X), dtype=np.float64)
    for i in range(len(X)):
        same = [dists[i, j] for j in range(dists.shape[1]) if train_y[idxs[i, j]] == pred[i]]
        pred_dist[i] = min(same) if same else float(dists[i, 0])
    conf = proba.max(axis=1)
    return {"pred": pred, "pred_dist": pred_dist, "nearest_dist": dists[:, 0],
            "confidence": conf, "dists": dists, "idxs": idxs}


def apply_threshold(pred: np.ndarray, pred_dist: np.ndarray, threshold: float) -> np.ndarray:
    out = np.asarray(pred, dtype=object).copy()
    out[pred_dist > threshold] = UNKNOWN
    return out


class KnnFaceClassifier:
    """Pembungkus model KNN yang dipersist ke knn.pkl."""

    def __init__(self, model_path: Path, k: int, threshold: float, grayscale: bool = True):
        self.model_path = Path(model_path)
        self.k = int(k)
        self.threshold = float(threshold)
        self.grayscale = bool(grayscale)
        self.clf: Optional[KNeighborsClassifier] = None
        self.X: Optional[np.ndarray] = None
        self.y: Optional[np.ndarray] = None
        self.trained_at: Optional[str] = None
        self._lock = threading.RLock()
        self.load()

    # ------------------------------------------------------------------ #
    @property
    def is_trained(self) -> bool:
        return self.clf is not None

    def info(self) -> dict:
        with self._lock:
            labels = sorted(set(self.y.tolist())) if self.y is not None else []
            return {
                "trained": self.is_trained,
                "k": self.k,
                "k_effective": int(self.clf.n_neighbors) if self.clf is not None else None,
                "distance_threshold": self.threshold,
                "n_samples": int(len(self.y)) if self.y is not None else 0,
                "n_classes": len(labels),
                "labels": labels,
                "trained_at": self.trained_at,
                "metric": "euclidean",
                "weights": "distance",
                "grayscale": self.grayscale,
                "dataset_format": "grayscale_112x112" if self.grayscale else "color_112x112",
            }

    # ------------------------------------------------------------------ #
    def train(self, X: np.ndarray, y: Sequence[str], k: Optional[int] = None,
              threshold: Optional[float] = None) -> dict:
        with self._lock:
            if k is not None:
                self.k = int(k)
            if threshold is not None:
                self.threshold = float(threshold)
            if len(y) == 0:
                self.clf, self.X, self.y = None, None, None
                self.trained_at = datetime.now().isoformat(timespec="seconds")
                self.save()
                return self.info()
            X = np.asarray(X, dtype=np.float32)
            norms = np.linalg.norm(X, axis=1, keepdims=True)
            norms[norms == 0] = 1.0
            X = X / norms
            self.X, self.y = X, np.asarray([str(v) for v in y])
            self.clf = build_knn(self.X, self.y, self.k)
            self.trained_at = datetime.now().isoformat(timespec="seconds")
            self.save()
            return self.info()

    def set_params(self, k: Optional[int] = None, threshold: Optional[float] = None) -> dict:
        with self._lock:
            if threshold is not None:
                self.threshold = float(threshold)
            if k is not None and int(k) != self.k:
                self.k = int(k)
                if self.X is not None:
                    self.clf = build_knn(self.X, self.y, self.k)
            self.save()
            return self.info()

    # ------------------------------------------------------------------ #
    def predict(self, embedding: np.ndarray, threshold: Optional[float] = None) -> dict:
        thr = self.threshold if threshold is None else float(threshold)
        with self._lock:
            if self.clf is None:
                return {"label": UNKNOWN, "accepted": False, "reason": "model_belum_dilatih",
                        "distance": None, "similarity": None, "threshold": thr, "knn_ms": 0.0}
            t0 = time.perf_counter()
            r = knn_predict_batch(self.clf, embedding.reshape(1, -1), self.y)
            knn_ms = (time.perf_counter() - t0) * 1000.0
            label = str(r["pred"][0])
            dist = float(r["pred_dist"][0])
            accepted = dist <= thr
            neighbors = [
                {"label": str(self.y[int(r["idxs"][0, j])]), "distance": round(float(r["dists"][0, j]), 4)}
                for j in range(r["dists"].shape[1])
            ]
        return {
            "label": label if accepted else UNKNOWN,
            "candidate": label,
            "accepted": bool(accepted),
            "reason": None if accepted else "jarak_melebihi_threshold",
            "distance": round(dist, 4),
            "similarity": round(distance_to_similarity(dist), 4),
            "vote_confidence": round(float(r["confidence"][0]), 4),
            "threshold": thr,
            "neighbors": neighbors,
            "knn_ms": knn_ms,
        }

    def nearest_other(self, embedding: np.ndarray, exclude_label: str) -> Optional[dict]:
        """Cari anggota lain paling mirip (deteksi potensi duplikasi saat enrollment)."""
        with self._lock:
            if self.X is None:
                return None
            mask = self.y != str(exclude_label)
            if not mask.any():
                return None
            d = np.linalg.norm(self.X[mask] - embedding.reshape(1, -1), axis=1)
            i = int(np.argmin(d))
            return {"label": str(self.y[mask][i]), "distance": round(float(d[i]), 4)}

    # ------------------------------------------------------------------ #
    def save(self) -> None:
        payload = {"clf": self.clf, "X": self.X, "y": self.y, "k": self.k,
                   "threshold": self.threshold, "trained_at": self.trained_at}
        tmp = self.model_path.with_suffix(".tmp")
        joblib.dump(payload, tmp)
        tmp.replace(self.model_path)

    def load(self) -> None:
        if not self.model_path.exists():
            return
        try:
            payload = joblib.load(self.model_path)
        except Exception:  # noqa: BLE001 - file rusak -> abaikan, latih ulang nanti
            return
        self.clf = payload.get("clf")
        self.X = payload.get("X")
        self.y = payload.get("y")
        self.k = int(payload.get("k", self.k))
        self.threshold = float(payload.get("threshold", self.threshold))
        self.trained_at = payload.get("trained_at")

    def gallery(self) -> tuple[Optional[np.ndarray], Optional[np.ndarray]]:
        with self._lock:
            return (None if self.X is None else self.X.copy(),
                    None if self.y is None else self.y.copy())


def labels_list(values) -> List[str]:
    return [str(v) for v in values]
