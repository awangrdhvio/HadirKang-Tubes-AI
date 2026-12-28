import os
import cv2
import joblib
import numpy as np
from sklearn.neighbors import KNeighborsClassifier

dataset_path = "dataset"
IMG_SIZE = (64, 64)
K_NEIGHBORS = 5

if not os.path.isdir(dataset_path):
    raise FileNotFoundError(
        f"Folder '{dataset_path}' tidak ditemukan. Jalankan FaceClassification_Capturer.py terlebih dahulu."
    )

faces = []
labels = []
label_map = {}

user_dirs = sorted(
    d for d in os.listdir(dataset_path)
    if os.path.isdir(os.path.join(dataset_path, d))
)

for label, user in enumerate(user_dirs):
    user_path = os.path.join(dataset_path, user)
    label_map[label] = user

    for img_name in os.listdir(user_path):
        img_path = os.path.join(user_path, img_name)
        img = cv2.imread(img_path, cv2.IMREAD_GRAYSCALE)
        if img is None:
            continue

        img_resized = cv2.resize(img, IMG_SIZE)
        img_eq = cv2.equalizeHist(img_resized)
        vec = img_eq.flatten().astype(np.float32)
        norm = np.linalg.norm(vec)
        if norm > 0:
            vec = vec / norm

        faces.append(vec)
        labels.append(label)

if len(faces) == 0:
    raise ValueError("Tidak ada gambar wajah yang valid di dalam folder dataset.")

X = np.array(faces, dtype=np.float32)
y = np.array(labels, dtype=np.int32)

k_eff = min(K_NEIGHBORS, len(X))
knn = KNeighborsClassifier(n_neighbors=k_eff, metric="euclidean", weights="distance")
knn.fit(X, y)

joblib.dump(
    {"model": knn, "label_map": label_map, "img_size": IMG_SIZE},
    "model_knn.pkl",
)
np.save("label_map.npy", label_map)

print(
    f"Model k-NN (k={k_eff}) berhasil dilatih dari {len(X)} gambar "
    f"({len(label_map)} kelas) dan disimpan ke model_knn.pkl!"
)
