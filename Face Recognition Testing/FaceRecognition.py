import cv2
import joblib
import numpy as np

THRESHOLD = 0.55  # Ambang jarak Euclidean (makin kecil makin ketat)

data = joblib.load("model_knn.pkl")
knn = data["model"]
label_map = data["label_map"]
IMG_SIZE = data["img_size"]

face_cascade = cv2.CascadeClassifier(
    cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
)

cap = cv2.VideoCapture(0)

while True:
    ret, frame = cap.read()
    if not ret:
        break

    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    faces = face_cascade.detectMultiScale(gray, scaleFactor=1.3, minNeighbors=5)

    for (x, y, w, h) in faces:
        wajah = gray[y:y + h, x:x + w]
        wajah_resized = cv2.resize(wajah, IMG_SIZE)
        wajah_eq = cv2.equalizeHist(wajah_resized)
        vec = wajah_eq.flatten().astype(np.float32)
        norm = np.linalg.norm(vec)
        if norm > 0:
            vec = vec / norm

        vec_2d = vec.reshape(1, -1)
        pred_label = int(knn.predict(vec_2d)[0])
        dists, _ = knn.kneighbors(vec_2d, n_neighbors=1)
        nearest_dist = float(dists[0][0])

        if nearest_dist <= THRESHOLD:
            nama = label_map[pred_label]
            text = f"{nama} (d={nearest_dist:.2f})"
            color = (0, 255, 0)
        else:
            text = f"Tidak Dikenali (d={nearest_dist:.2f})"
            color = (0, 0, 255)

        cv2.rectangle(frame, (x, y), (x + w, y + h), color, 2)
        cv2.putText(frame, text, (x, y - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.7, color, 2)

    cv2.imshow("Pengenalan Wajah (k-NN)", frame)

    if cv2.waitKey(1) & 0xFF == ord("q"):
        break

cap.release()
cv2.destroyAllWindows()
