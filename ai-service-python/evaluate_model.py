#!/usr/bin/env python3
"""
evaluate_model.py — Modul validasi & evaluasi kuantitatif model AI Hadir Kang.

Mengukur secara empiris:
  * Grid search hyperparameter k ∈ {1,3,5,7} x distance threshold (mis. 0.60–1.20 step 0.05)
  * Rank-1 Identification Accuracy (closed-set), FAR, FRR, TAR, misidentification rate
  * Equal Error Rate (EER) per k + titik operasi optimal (FAR < 1%)
  * Confusion matrix & classification report (precision, recall, F1 per kelas)
  * Benchmark latensi CPU per tahap: YuNet Detection, SFace Alignment & Embedding, KNN Prediction

Struktur dataset (WAJIB terpisah dari data enrollment yang diuji):
  dataset/
    gallery/<label>/*.jpg      -> galeri/“data latih” (meniru enrollment, 5–10 foto/orang)
    validation/<label>/*.jpg   -> probe genuine (foto BERBEDA dari orang yang sama)
    impostor/**/*.jpg          -> wajah orang yang TIDAK terdaftar di galeri

Alternatif: --gallery-source model  -> galeri diambil dari models/knn.pkl (hasil enrollment
di aplikasi). Pada mode ini nama folder validation/<label> harus = ID anggota di database.

Contoh:
  python evaluate_model.py --dataset dataset --k 1 3 5 7 --thr-min 0.60 --thr-max 1.20 --thr-step 0.05
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import platform
import shutil
import statistics
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.classifier import UNKNOWN, apply_threshold, build_knn, knn_predict_batch  # noqa: E402

IMG_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
FAR_TARGET = 0.01
RANK1_TARGET = 0.95
LATENCY_TARGET_MS = 1000.0


# =========================================================================== #
# Dataset
# =========================================================================== #
def _md5(path: Path) -> str:
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def list_labeled(folder: Path) -> List[Tuple[Path, str]]:
    items: List[Tuple[Path, str]] = []
    if not folder.exists():
        return items
    for sub in sorted(p for p in folder.iterdir() if p.is_dir()):
        for f in sorted(sub.rglob("*")):
            if f.suffix.lower() in IMG_EXT:
                items.append((f, sub.name))
    return items


def list_images(folder: Path) -> List[Path]:
    if not folder.exists():
        return []
    return [f for f in sorted(folder.rglob("*")) if f.suffix.lower() in IMG_EXT]


# =========================================================================== #
# Ekstraksi embedding + pengukuran latensi per tahap
# =========================================================================== #
def extract_embeddings(pipeline, items: Sequence[Tuple[Path, str]], resize_width: Optional[int] = 640,
                       log=print) -> dict:
    from app.vision import read_image_file  # import lokal: butuh OpenCV
    import cv2

    X, y, fta, timings = [], [], [], []
    for i, (path, label) in enumerate(items, 1):
        img = read_image_file(path)
        if img is None:
            fta.append({"file": str(path), "label": label, "reason": "gagal_dibaca"})
            continue
        if resize_width and img.shape[1] > resize_width:
            scale = resize_width / img.shape[1]
            img = cv2.resize(img, (resize_width, int(round(img.shape[0] * scale))), interpolation=cv2.INTER_AREA)
        # Evaluasi: tidak menolak karena kualitas, hanya karena wajah tidak terdeteksi (Failure To Acquire)
        res = pipeline.run(img, mode="recognition", embed_even_if_bad=True)
        if res.embedding is None:
            fta.append({"file": str(path), "label": label, "reason": "wajah_tidak_terdeteksi"})
            timings.append({"detect_ms": res.timings.get("detect_ms", 0.0)})
            continue
        X.append(res.embedding)
        y.append(label)
        timings.append({"detect_ms": res.timings["detect_ms"], "align_embed_ms": res.timings["align_embed_ms"],
                        "file": str(path)})
        if i % 25 == 0:
            log(f"  ...{i}/{len(items)} gambar diproses")
    return {"X": np.asarray(X, dtype=np.float32).reshape(-1, 128) if X else np.zeros((0, 128), np.float32),
            "y": np.asarray(y), "fta": fta, "timings": timings}


def _stats(values: Iterable[float]) -> dict:
    v = [float(x) for x in values]
    if not v:
        return {"n": 0, "mean": None, "median": None, "p95": None, "max": None, "min": None}
    arr = np.asarray(v)
    return {"n": len(v), "mean": round(float(arr.mean()), 3), "median": round(float(np.median(arr)), 3),
            "p95": round(float(np.percentile(arr, 95)), 3), "max": round(float(arr.max()), 3),
            "min": round(float(arr.min()), 3)}


# =========================================================================== #
# Inti evaluasi (murni numerik — dapat diuji tanpa model ONNX)
# =========================================================================== #
def make_thresholds(tmin: float, tmax: float, step: float) -> List[float]:
    n = int(round((tmax - tmin) / step))
    return [round(tmin + i * step, 4) for i in range(n + 1)]


def _eer(curve: List[dict]) -> dict:
    """EER via interpolasi linear titik silang FAR & FRR."""
    pts = [c for c in curve if c["far"] is not None]
    if not pts:
        return {"eer": None, "threshold": None}
    for a, b in zip(pts, pts[1:]):
        da, db = a["far"] - a["frr"], b["far"] - b["frr"]
        if da == 0:
            return {"eer": round(a["far"], 6), "threshold": a["threshold"]}
        if da * db < 0:
            r = da / (da - db)
            thr = a["threshold"] + r * (b["threshold"] - a["threshold"])
            far = a["far"] + r * (b["far"] - a["far"])
            frr = a["frr"] + r * (b["frr"] - a["frr"])
            return {"eer": round((far + frr) / 2, 6), "threshold": round(thr, 4)}
    best = min(pts, key=lambda c: abs(c["far"] - c["frr"]))
    return {"eer": round((best["far"] + best["frr"]) / 2, 6), "threshold": best["threshold"], "approx": True}


def evaluate_embeddings(gal_X: np.ndarray, gal_y: np.ndarray, gen_X: np.ndarray, gen_y: np.ndarray,
                        imp_X: np.ndarray, k_values: Sequence[int], thresholds: Sequence[float],
                        gen_fta_labels: Sequence[str] = (), n_imp_fta: int = 0,
                        far_target: float = FAR_TARGET) -> dict:
    from sklearn.metrics import classification_report, confusion_matrix

    gal_y = np.asarray([str(v) for v in gal_y])
    gen_y = np.asarray([str(v) for v in gen_y])
    if len(gal_y) == 0:
        raise ValueError("Galeri kosong — tidak ada embedding untuk melatih KNN.")
    if len(gen_y) == 0 and len(gen_fta_labels) == 0:
        raise ValueError("Tidak ada probe genuine pada dataset validasi.")

    gallery_labels = set(gal_y.tolist())
    unknown_in_val = sorted(set(gen_y.tolist()) - gallery_labels)
    if unknown_in_val:
        raise ValueError(f"Label validasi tidak ada di galeri: {unknown_in_val[:10]}")

    n_gen_total = len(gen_y) + len(gen_fta_labels)
    n_imp_total = len(imp_X) + n_imp_fta
    ks = sorted({max(1, min(int(k), len(gal_y))) for k in k_values})

    grid: List[dict] = []
    per_k: List[dict] = []
    cache: Dict[int, dict] = {}
    for k in ks:
        clf = build_knn(gal_X, gal_y, k)
        rg = knn_predict_batch(clf, gen_X, gal_y) if len(gen_X) else None
        ri = knn_predict_batch(clf, imp_X, gal_y) if len(imp_X) else None
        cache[k] = {"clf": clf, "rg": rg, "ri": ri}
        rank1_correct = int((rg["pred"] == gen_y).sum()) if rg is not None else 0
        rank1 = rank1_correct / n_gen_total
        curve = []
        for t in thresholds:
            if rg is not None:
                acc_g = rg["pred_dist"] <= t
                correct = acc_g & (rg["pred"] == gen_y)
                n_acc_g, n_correct = int(acc_g.sum()), int(correct.sum())
                n_misid = n_acc_g - n_correct
            else:
                n_acc_g = n_correct = n_misid = 0
            n_acc_i = int((ri["pred_dist"] <= t).sum()) if ri is not None else 0
            frr = (n_gen_total - n_acc_g) / n_gen_total
            far = (n_acc_i / n_imp_total) if n_imp_total else None
            tar = n_correct / n_gen_total
            open_acc = ((n_correct + (n_imp_total - n_acc_i)) / (n_gen_total + n_imp_total))
            row = {"k": k, "threshold": float(t), "far": None if far is None else round(far, 6),
                   "frr": round(frr, 6), "tar": round(tar, 6), "misid_rate": round(n_misid / n_gen_total, 6),
                   "open_set_accuracy": round(open_acc, 6), "rank1_accuracy": round(rank1, 6),
                   "false_accepts": n_acc_i, "false_rejects": n_gen_total - n_acc_g, "misidentifications": n_misid}
            curve.append(row)
            grid.append(row)
        eer = _eer(curve)
        per_k.append({"k": k, "rank1_accuracy": round(rank1, 6), "eer": eer["eer"],
                      "eer_threshold": eer["threshold"]})

    # ---- Pemilihan titik operasi optimal ----
    if n_imp_total:
        feasible = [g for g in grid if g["far"] < far_target]
        pool = feasible if feasible else sorted(grid, key=lambda g: g["far"])[: max(1, len(ks))]
        # Standar biometrik: maksimalkan TAR (min. FRR) dengan syarat FAR < target.
        # Seri: FAR lebih kecil -> threshold lebih ketat -> k lebih kecil.
        best = max(pool, key=lambda g: (g["tar"], -g["far"], -g["threshold"], -g["k"]))
        criterion = ("maksimal TAR (FRR terendah) dengan syarat FAR < 1%" if feasible
                     else "tidak ada titik dengan FAR < 1%; dipilih FAR terendah")
    else:
        best = max(grid, key=lambda g: (g["tar"], -g["threshold"]))
        criterion = "tanpa data impostor: maksimal TAR (FAR tidak dapat diukur!)"
    bk, bt = best["k"], best["threshold"]

    # ---- Confusion matrix & classification report di titik optimal ----
    c = cache[bk]
    y_true = list(gen_y) + list(gen_fta_labels) + [UNKNOWN] * n_imp_total
    pred_g = list(apply_threshold(c["rg"]["pred"], c["rg"]["pred_dist"], bt)) if c["rg"] is not None else []
    pred_i = list(apply_threshold(c["ri"]["pred"], c["ri"]["pred_dist"], bt)) if c["ri"] is not None else []
    y_pred = pred_g + [UNKNOWN] * len(gen_fta_labels) + pred_i + [UNKNOWN] * n_imp_fta
    y_true = [str(v) for v in y_true]
    y_pred = [str(v) for v in y_pred]
    labels = sorted(gallery_labels) + [UNKNOWN]
    cm = confusion_matrix(y_true, y_pred, labels=labels)
    cls_rep = classification_report(y_true, y_pred, labels=labels, output_dict=True, zero_division=0)

    best_eer = next(p for p in per_k if p["k"] == bk)
    return {
        "grid": grid,
        "per_k": per_k,
        "best": {**best, "eer": best_eer["eer"], "eer_threshold": best_eer["eer_threshold"],
                 "criterion": criterion},
        "confusion_matrix": {"labels": labels, "matrix": cm.tolist()},
        "classification_report": cls_rep,
        "counts": {"gallery_samples": int(len(gal_y)), "gallery_identities": len(gallery_labels),
                   "genuine_probes": n_gen_total, "genuine_fta": len(gen_fta_labels),
                   "impostor_probes": n_imp_total, "impostor_fta": n_imp_fta},
        "_cache": cache,
    }


def benchmark_knn(clf, gal_y: np.ndarray, probes: np.ndarray, repeat: int = 1) -> List[float]:
    """Latensi KNN per frame tunggal (bukan batch) agar mencerminkan kondisi real-time."""
    out = []
    for vec in probes:
        for _ in range(repeat):
            t0 = time.perf_counter()
            knn_predict_batch(clf, vec.reshape(1, -1), gal_y)
            out.append((time.perf_counter() - t0) * 1000.0)
    return out


# =========================================================================== #
# Laporan
# =========================================================================== #
def to_jsonable(obj):
    """Konversi rekursif tipe numpy -> tipe Python agar aman di-serialisasi JSON."""
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [to_jsonable(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return to_jsonable(obj.tolist())
    if isinstance(obj, np.integer):
        return int(obj)
    if isinstance(obj, np.floating):
        return float(obj)
    if isinstance(obj, np.bool_):
        return bool(obj)
    return obj


def _pct(v: Optional[float]) -> str:
    return "n/a" if v is None else f"{v * 100:.2f}%"


def build_markdown(rep: dict) -> str:
    m, b, lat, tg = rep["meta"], rep["best"], rep["latency"], rep["targets"]
    ok = lambda f: "✅ LULUS" if f else ("⚠️ n/a" if f is None else "❌ GAGAL")  # noqa: E731
    lines = [
        "# Laporan Evaluasi & Kalibrasi Model AI — Hadir Kang", "",
        f"- Dibuat: {m['generated_at']}",
        f"- Sumber galeri: `{m['gallery_source']}` · Dataset: `{m['dataset_dir']}`",
        f"- Galeri: {rep['counts']['gallery_samples']} embedding / {rep['counts']['gallery_identities']} identitas",
        f"- Probe genuine: {rep['counts']['genuine_probes']} (FTA {rep['counts']['genuine_fta']}) · "
        f"Probe impostor: {rep['counts']['impostor_probes']} (FTA {rep['counts']['impostor_fta']})",
        f"- Platform: {m['platform']} · CPU: {m['cpu']} · OpenCV {m['opencv']} · scikit-learn {m['sklearn']}", "",
        "## Titik Operasi Optimal", "",
        f"Kriteria: {b['criterion']}", "",
        "| Parameter / Metrik | Nilai | Target | Status |", "|---|---|---|---|",
        f"| k | {b['k']} | – | – |",
        f"| Distance threshold | {b['threshold']:.2f} | – | – |",
        f"| Rank-1 Identification Accuracy | {_pct(b['rank1_accuracy'])} | ≥ 95% | {ok(tg['rank1_accuracy_ge_95'])} |",
        f"| FAR | {_pct(b['far'])} | < 1% | {ok(tg['far_lt_1'])} |",
        f"| FRR | {_pct(b['frr'])} | – | – |",
        f"| TAR (diterima & benar) | {_pct(b['tar'])} | – | – |",
        f"| Misidentification rate | {_pct(b['misid_rate'])} | – | – |",
        f"| Open-set accuracy | {_pct(b['open_set_accuracy'])} | – | – |",
        f"| EER (k={b['k']}) | {_pct(b['eer'])} @ thr {b['eer_threshold']} | – | – |",
        f"| Latensi total rata-rata | {lat['total_ms']['mean']} ms | < 1000 ms | {ok(tg['latency_lt_1000ms'])} |", "",
        "## Ringkasan per k", "", "| k | Rank-1 | EER | Threshold EER |", "|---|---|---|---|",
    ]
    for p in rep["per_k"]:
        lines.append(f"| {p['k']} | {_pct(p['rank1_accuracy'])} | {_pct(p['eer'])} | {p['eer_threshold']} |")
    lines += ["", "## Grid Search (trade-off FAR/FRR)", "",
              "| k | thr | FAR | FRR | TAR | Open-set Acc |", "|---|---|---|---|---|---|"]
    for g in rep["grid"]:
        lines.append(f"| {g['k']} | {g['threshold']:.2f} | {_pct(g['far'])} | {_pct(g['frr'])} | "
                     f"{_pct(g['tar'])} | {_pct(g['open_set_accuracy'])} |")
    lines += ["", "## Latensi Inferensi CPU (ms per frame)", "",
              "| Tahap | Mean | Median | P95 | Max |", "|---|---|---|---|---|"]
    names = {"detect_ms": "YuNet Detection", "align_embed_ms": "SFace Alignment & Embedding",
             "knn_ms": "KNN Prediction", "total_ms": "TOTAL"}
    for key, name in names.items():
        s = lat[key]
        lines.append(f"| {name} | {s['mean']} | {s['median']} | {s['p95']} | {s['max']} |")
    cm = rep["confusion_matrix"]
    lines += ["", "## Confusion Matrix (baris = sebenarnya, kolom = prediksi)", "",
              "| | " + " | ".join(cm["labels"]) + " |", "|---" * (len(cm["labels"]) + 1) + "|"]
    for lab, row in zip(cm["labels"], cm["matrix"]):
        lines.append(f"| **{lab}** | " + " | ".join(str(v) for v in row) + " |")
    lines += ["", "## Classification Report", "", "| Kelas | Precision | Recall | F1 | Support |",
              "|---|---|---|---|---|"]
    for lab, v in rep["classification_report"].items():
        if isinstance(v, dict):
            lines.append(f"| {lab} | {v['precision']:.4f} | {v['recall']:.4f} | {v['f1-score']:.4f} | "
                         f"{int(v['support'])} |")
    lines += ["", "## Rekomendasi", "", rep["recommendation"], ""]
    return "\n".join(lines)


def write_reports(rep: dict, out_dir: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    files = {}
    p = out_dir / f"eval_{stamp}.json"
    p.write_text(json.dumps(rep, indent=2, ensure_ascii=False), encoding="utf-8")
    files["json"] = p
    p = out_dir / f"eval_{stamp}.md"
    p.write_text(build_markdown(rep), encoding="utf-8")
    files["md"] = p
    p = out_dir / f"eval_{stamp}_grid.csv"
    with open(p, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rep["grid"][0].keys()))
        w.writeheader()
        w.writerows(rep["grid"])
    files["csv"] = p
    p = out_dir / f"eval_{stamp}_confusion.csv"
    with open(p, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["actual\\pred"] + rep["confusion_matrix"]["labels"])
        for lab, row in zip(rep["confusion_matrix"]["labels"], rep["confusion_matrix"]["matrix"]):
            w.writerow([lab] + row)
    files["confusion_csv"] = p
    try:  # grafik opsional
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(8, 5))
        for k in sorted({g["k"] for g in rep["grid"]}):
            rows = [g for g in rep["grid"] if g["k"] == k]
            t = [r["threshold"] for r in rows]
            if rows[0]["far"] is not None:
                ax.plot(t, [r["far"] * 100 for r in rows], "--", label=f"FAR k={k}")
            ax.plot(t, [r["frr"] * 100 for r in rows], "-", label=f"FRR k={k}")
        ax.axhline(1.0, color="red", lw=0.8, ls=":", label="Target FAR 1%")
        ax.set_xlabel("Euclidean distance threshold")
        ax.set_ylabel("Rate (%)")
        ax.set_title("Trade-off FAR vs FRR")
        ax.legend(fontsize=7, ncol=2)
        ax.grid(alpha=0.3)
        p = out_dir / f"eval_{stamp}_far_frr.png"
        fig.savefig(p, dpi=130, bbox_inches="tight")
        plt.close(fig)
        files["png"] = p
    except Exception:  # noqa: BLE001
        pass
    latest_names = {"json": "latest.json", "md": "latest.md", "csv": "latest_grid.csv",
                    "confusion_csv": "latest_confusion.csv", "png": "latest_far_frr.png"}
    for kind, path in files.items():
        shutil.copyfile(path, out_dir / latest_names[kind])
    return {k: str(v) for k, v in files.items()}


# =========================================================================== #
# Orkestrasi penuh
# =========================================================================== #
def run_evaluation(dataset_dir: Path, k_values: Sequence[int], thr_min: float, thr_max: float,
                   thr_step: float, gallery_source: str = "dataset", pipeline=None, classifier=None,
                   resize_width: Optional[int] = 640, out_dir: Optional[Path] = None, log=print) -> dict:
    import cv2
    import sklearn

    from app.config import settings
    if pipeline is None:
        from app.vision import FacePipeline
        pipeline = FacePipeline(settings)

    dataset_dir = Path(dataset_dir)
    thresholds = make_thresholds(thr_min, thr_max, thr_step)
    gal_items = list_labeled(dataset_dir / "gallery")
    val_items = list_labeled(dataset_dir / "validation")
    imp_items = [(p, UNKNOWN) for p in list_images(dataset_dir / "impostor")]

    # Cegah kebocoran data: buang probe yang identik byte-per-byte dengan gambar galeri
    gal_hashes = {_md5(p) for p, _ in gal_items}
    excluded = [str(p) for p, _ in val_items + imp_items if _md5(p) in gal_hashes]
    val_items = [(p, l) for p, l in val_items if str(p) not in excluded]
    imp_items = [(p, l) for p, l in imp_items if str(p) not in excluded]
    if excluded:
        log(f"[!] {len(excluded)} probe identik dengan galeri dikeluarkan (mencegah data leakage).")

    log(f"[1/4] Ekstraksi embedding galeri ({gallery_source})...")
    if gallery_source == "model":
        from app.classifier import KnnFaceClassifier
        classifier = classifier or KnnFaceClassifier(settings.knn_path, settings.knn_k, settings.distance_threshold)
        gal_X, gal_y = classifier.gallery()
        if gal_X is None:
            raise ValueError("knn.pkl belum berisi galeri. Lakukan enrollment terlebih dahulu.")
        gal_fta = []
    else:
        g = extract_embeddings(pipeline, gal_items, resize_width, log)
        gal_X, gal_y, gal_fta = g["X"], g["y"], g["fta"]

    log(f"[2/4] Ekstraksi probe genuine ({len(val_items)}) & impostor ({len(imp_items)})...")
    gv = extract_embeddings(pipeline, val_items, resize_width, log)
    gi = extract_embeddings(pipeline, imp_items, resize_width, log)

    log("[3/4] Grid search k x threshold...")
    res = evaluate_embeddings(gal_X, gal_y, gv["X"], gv["y"], gi["X"], k_values, thresholds,
                              gen_fta_labels=[f["label"] for f in gv["fta"]], n_imp_fta=len(gi["fta"]))

    log("[4/4] Benchmark latensi CPU...")
    best_clf = res["_cache"][res["best"]["k"]]["clf"]
    probe_timings = [t for t in gv["timings"] + gi["timings"] if "align_embed_ms" in t]
    probes = np.vstack([a for a in (gv["X"], gi["X"]) if len(a)]) if (len(gv["X"]) + len(gi["X"])) else np.zeros((0, 128))
    knn_ms = benchmark_knn(best_clf, np.asarray(gal_y), probes)
    total = [t["detect_ms"] + t["align_embed_ms"] + kms for t, kms in zip(probe_timings, knn_ms)]
    latency = {"detect_ms": _stats(t["detect_ms"] for t in probe_timings),
               "align_embed_ms": _stats(t["align_embed_ms"] for t in probe_timings),
               "knn_ms": _stats(knn_ms), "total_ms": _stats(total),
               "device": "CPU (tanpa GPU)", "resize_width": resize_width}

    best = res["best"]
    targets = {
        "rank1_accuracy_ge_95": best["rank1_accuracy"] >= RANK1_TARGET,
        "far_lt_1": None if best["far"] is None else best["far"] < FAR_TARGET,
        "latency_lt_1000ms": None if latency["total_ms"]["mean"] is None else latency["total_ms"]["mean"] < LATENCY_TARGET_MS,
    }
    rec = (f"Gunakan k={best['k']} dan distance threshold={best['threshold']:.2f} "
           f"(FAR {_pct(best['far'])}, FRR {_pct(best['frr'])}, Rank-1 {_pct(best['rank1_accuracy'])}). ")
    if best["eer_threshold"] is not None:
        rec += (f"EER k={best['k']} = {_pct(best['eer'])} pada threshold ≈ {best['eer_threshold']}. "
                "Threshold operasi sengaja dipilih lebih ketat dari titik EER untuk menekan FAR < 1% "
                "(prioritas keamanan presensi).")
    if gv["fta"] or gi["fta"]:
        rec += f" Terdapat {len(gv['fta']) + len(gi['fta'])} gambar gagal dideteksi (FTA) — periksa pencahayaan/ukuran wajah."

    report = {
        "meta": {
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "dataset_dir": str(dataset_dir), "gallery_source": gallery_source,
            "platform": platform.platform(), "cpu": platform.processor() or platform.machine(),
            "python": platform.python_version(), "opencv": cv2.__version__, "sklearn": sklearn.__version__,
            "k_values": list(k_values), "thresholds": thresholds, "excluded_duplicates": excluded,
            "gallery_fta": gal_fta, "genuine_fta": gv["fta"], "impostor_fta": gi["fta"],
        },
        "counts": res["counts"], "grid": res["grid"], "per_k": res["per_k"], "best": best,
        "targets": targets, "confusion_matrix": res["confusion_matrix"],
        "classification_report": res["classification_report"], "latency": latency, "recommendation": rec,
    }
    report = to_jsonable(report)
    if out_dir is not None:
        report["files"] = write_reports(report, Path(out_dir))
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Evaluasi kuantitatif model presensi wajah (YuNet + SFace + KNN)")
    ap.add_argument("--dataset", default="dataset", help="folder dataset (gallery/validation/impostor)")
    ap.add_argument("--k", nargs="+", type=int, default=[1, 3, 5, 7])
    ap.add_argument("--thr-min", type=float, default=0.60)
    ap.add_argument("--thr-max", type=float, default=1.20)
    ap.add_argument("--thr-step", type=float, default=0.05)
    ap.add_argument("--gallery-source", choices=["dataset", "model"], default="dataset")
    ap.add_argument("--resize-width", type=int, default=640, help="0 = tanpa resize")
    ap.add_argument("--out", default="reports")
    ap.add_argument("--apply", action="store_true", help="terapkan k & threshold optimal ke knn.pkl")
    a = ap.parse_args()

    t0 = time.time()
    rep = run_evaluation(Path(a.dataset), a.k, a.thr_min, a.thr_max, a.thr_step, a.gallery_source,
                         resize_width=a.resize_width or None, out_dir=Path(a.out))
    b, lat = rep["best"], rep["latency"]["total_ms"]
    print("\n================ HASIL EVALUASI ================")
    print(f"k optimal              : {b['k']}")
    print(f"Threshold optimal      : {b['threshold']:.2f}")
    print(f"Rank-1 Accuracy        : {_pct(b['rank1_accuracy'])}  (target >= 95%)")
    print(f"FAR                    : {_pct(b['far'])}  (target < 1%)")
    print(f"FRR                    : {_pct(b['frr'])}")
    print(f"EER                    : {_pct(b['eer'])} @ {b['eer_threshold']}")
    print(f"Latensi total (mean)   : {lat['mean']} ms (p95 {lat['p95']} ms, target < 1000 ms)")
    print(f"Laporan                : {rep.get('files')}")
    print(f"Durasi evaluasi        : {time.time() - t0:.1f} s")
    if a.apply:
        from app.classifier import KnnFaceClassifier
        from app.config import settings
        clf = KnnFaceClassifier(settings.knn_path, settings.knn_k, settings.distance_threshold)
        clf.set_params(k=b["k"], threshold=b["threshold"])
        print(f"Parameter diterapkan ke {settings.knn_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
