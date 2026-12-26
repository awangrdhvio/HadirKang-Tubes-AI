// Akses kamera (getUserMedia) + kompresi frame ke JPEG Base64

export async function startCamera(video, { width = 1280, height = 720, facingMode = 'user' } = {}) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Browser tidak mendukung kamera. Gunakan Chrome/Edge/Firefox terbaru via http://localhost atau HTTPS.');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: width }, height: { ideal: height }, facingMode } });
  } catch (err) {
    const map = { NotAllowedError: 'Izin kamera ditolak. Izinkan akses kamera di browser.', NotFoundError: 'Kamera tidak ditemukan.', NotReadableError: 'Kamera sedang dipakai aplikasi lain.' };
    throw new Error(map[err.name] || `Gagal membuka kamera: ${err.message}`);
  }
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
  return stream;
}

export function stopCamera(video) {
  const s = video && video.srcObject;
  if (s) s.getTracks().forEach((t) => t.stop());
  if (video) video.srcObject = null;
}

const work = document.createElement('canvas');
/** Ambil frame dari video (orientasi asli, TIDAK dicerminkan) lalu kompres ke JPEG base64. */
export function captureFrame(video, maxWidth = 640, quality = 0.72) {
  const vw = video.videoWidth; const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const scale = Math.min(1, maxWidth / vw);
  work.width = Math.round(vw * scale);
  work.height = Math.round(vh * scale);
  const ctx = work.getContext('2d');
  ctx.drawImage(video, 0, 0, work.width, work.height);
  return { dataUrl: work.toDataURL('image/jpeg', quality), width: work.width, height: work.height };
}

/**
 * Gambar bounding box + 5 landmark di canvas overlay.
 * Video ditampilkan mirror (CSS scaleX(-1)), jadi koordinat x dicerminkan manual agar teks tidak terbalik.
 * Juga memperhitungkan object-fit: cover.
 */
export function drawFace(canvas, video, frameSize, face, { color = '#2563EB', label = '', sub = '' } = {}) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  if (!face || !frameSize) return;
  const [fw, fh] = frameSize;
  const scale = Math.max(rect.width / fw, rect.height / fh); // object-fit: cover
  const offX = (rect.width - fw * scale) / 2;
  const offY = (rect.height - fh * scale) / 2;
  const [x, y, w, h] = face.bbox;
  const bx = rect.width - (offX + (x + w) * scale); // mirror
  const by = offY + y * scale;
  const bw = w * scale; const bh = h * scale;

  ctx.lineWidth = 2.5;
  ctx.strokeStyle = color;
  ctx.shadowColor = color; ctx.shadowBlur = 12;
  const c = Math.min(bw, bh) * 0.22;
  ctx.beginPath(); // sudut bracket
  [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]].forEach(([px, py, sx, sy]) => {
    ctx.moveTo(px, py + sy * c); ctx.lineTo(px, py); ctx.lineTo(px + sx * c, py);
  });
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.35; ctx.lineWidth = 1; ctx.strokeRect(bx, by, bw, bh); ctx.globalAlpha = 1;

  if (face.landmarks) {
    ctx.fillStyle = color;
    face.landmarks.forEach(([lx, ly]) => {
      ctx.beginPath(); ctx.arc(rect.width - (offX + lx * scale), offY + ly * scale, 2.6, 0, Math.PI * 2); ctx.fill();
    });
  }
  if (label) {
    ctx.font = '600 14px Inter, Segoe UI, sans-serif';
    const tw = Math.max(ctx.measureText(label).width, sub ? ctx.measureText(sub).width * 0.85 : 0) + 16;
    const th = sub ? 40 : 24;
    const ty = by - th - 6 < 0 ? by + bh + 6 : by - th - 6;
    ctx.fillStyle = 'rgba(11,15,25,.85)'; ctx.fillRect(bx, ty, tw, th);
    ctx.fillStyle = color; ctx.fillRect(bx, ty, 3, th);
    ctx.fillStyle = '#F8FAFC'; ctx.fillText(label, bx + 9, ty + 17);
    if (sub) { ctx.font = '12px JetBrains Mono, Consolas, monospace'; ctx.fillStyle = '#94A3B8'; ctx.fillText(sub, bx + 9, ty + 33); }
  }
}

export function clearCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}
