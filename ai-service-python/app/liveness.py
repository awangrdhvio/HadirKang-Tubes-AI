"""Liveness detection berbasis tantangan gerakan kepala (perubahan sudut yaw).

Yaw diestimasi dari 5 landmark YuNet:
    rasio_yaw = (x_hidung - x_tengah_mata) / jarak_antar_mata
Nilai ~0 saat menghadap lurus. Gambar diproses dalam orientasi kamera asli (tidak dicerminkan):
ketika subjek menoleh ke KIRI-nya, hidung bergeser ke kanan citra (rasio > 0).

Tantangan: sistem meminta subjek (1) menghadap lurus, lalu (2) menoleh ke arah acak
(kiri/kanan) melewati ambang yaw, dalam batas waktu tertentu. Foto cetak/layar statis tidak
dapat menghasilkan pola perubahan geometri ini secara alami.
"""
from __future__ import annotations

import random
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Dict, List, Optional

INSTRUKSI = {
    "kiri": "Tolehkan kepala perlahan ke KIRI Anda",
    "kanan": "Tolehkan kepala perlahan ke KANAN Anda",
}


def yaw_ratio(landmarks: List[List[float]]) -> float:
    (rex, rey), (lex, ley), (nx, ny) = landmarks[0], landmarks[1], landmarks[2]
    mid_x = (rex + lex) / 2.0
    eye_dist = max(1e-6, ((lex - rex) ** 2 + (ley - rey) ** 2) ** 0.5)
    return (nx - mid_x) / eye_dist


@dataclass
class LivenessState:
    token: str
    challenge: str
    created: float
    frontal_seen: bool = False
    passed: bool = False
    failed: bool = False
    label: Optional[str] = None
    yaw_history: List[float] = field(default_factory=list)


class LivenessTracker:
    def __init__(self, timeout_s: float = 10.0, turn_thr: float = 0.22, front_thr: float = 0.10):
        self.timeout_s = timeout_s
        self.turn_thr = turn_thr
        self.front_thr = front_thr
        self._states: Dict[str, LivenessState] = {}
        self._lock = threading.Lock()

    def _gc(self) -> None:
        now = time.time()
        for k in [k for k, s in self._states.items() if now - s.created > self.timeout_s * 6]:
            self._states.pop(k, None)

    def _new(self, token: Optional[str] = None) -> LivenessState:
        st = LivenessState(token=token or uuid.uuid4().hex,
                           challenge=random.choice(["kiri", "kanan"]), created=time.time())
        self._states[st.token] = st
        return st

    def reset(self, token: Optional[str]) -> None:
        with self._lock:
            if token:
                self._states.pop(token, None)

    def update(self, token: Optional[str], landmarks: Optional[List[List[float]]],
               label: Optional[str]) -> dict:
        with self._lock:
            self._gc()
            st = self._states.get(token) if token else None
            if st is None:
                st = self._new(token)
            # Jika identitas berganti di tengah tantangan -> mulai ulang (cegah pergantian orang/foto)
            if label and st.label and label != st.label and not st.passed:
                self._states.pop(st.token, None)
                st = self._new(st.token)
            if label:
                st.label = label
            now = time.time()
            if not st.passed and not st.failed and now - st.created > self.timeout_s:
                st.failed = True
            yaw = None
            if landmarks is not None and not st.passed and not st.failed:
                yaw = yaw_ratio(landmarks)
                st.yaw_history.append(round(yaw, 3))
                st.yaw_history = st.yaw_history[-30:]
                if abs(yaw) <= self.front_thr:
                    st.frontal_seen = True
                elif st.frontal_seen:
                    if st.challenge == "kiri" and yaw >= self.turn_thr:
                        st.passed = True
                    elif st.challenge == "kanan" and yaw <= -self.turn_thr:
                        st.passed = True
            status = "passed" if st.passed else ("failed" if st.failed else "pending")
            if status == "pending":
                instruction = ("Hadapkan wajah lurus ke kamera" if not st.frontal_seen
                               else INSTRUKSI[st.challenge])
            elif status == "passed":
                instruction = "Liveness terverifikasi"
            else:
                instruction = "Waktu tantangan habis / gerakan tidak sesuai"
            return {
                "token": st.token,
                "status": status,
                "challenge": st.challenge,
                "instruction": instruction,
                "frontal_seen": st.frontal_seen,
                "yaw": None if yaw is None else round(yaw, 3),
                "remaining_s": max(0.0, round(self.timeout_s - (now - st.created), 1)),
            }
