// ============================================================
// modelB.js - Sinyal napas dari posisi bahu (MediaPipe Pose Landmarker)
// ------------------------------------------------------------
// Dipakai sebagai pembanding modelA.js. File ini MANDIRI: punya
// instance Pose Landmarker sendiri dan tidak bergantung pada modelA.
//
// Langkah per frame:
// 1. Pose Landmarker mencari landmark tubuh.
// 2. Ambil bahu kiri (11) dan bahu kanan (12).
// 3. Filter visibility: jika salah satu bahu kurang terlihat,
//    frame ini dibuang (hasil null).
// 4. Rata-ratakan y bahu kiri dan kanan.
// 5. Normalisasi dengan jarak bahu |x11 - x12|, supaya sinyal
//    tidak bergantung pada jarak orang ke kamera.
// ============================================================

// ---------- Dependency ----------
import {
  FilesetResolver,
  PoseLandmarker,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';

// Runtime WASM dan file model, diunduh saat muatModelB() dipanggil
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// ---------- Pengaturan & state ----------
// Indeks landmark MediaPipe Pose
const BAHU_KIRI = 11;
const BAHU_KANAN = 12;

// Frame dibuang jika visibility salah satu bahu di bawah nilai ini
// (visibility = keyakinan model bahwa titik itu terlihat, 0..1).
const VISIBILITAS_MIN = 0.5;

// Jarak bahu (piksel) di bawah ini dianggap tidak valid (hindari bagi nol)
const JARAK_MIN = 1;

let poseLandmarker = null;

// ------------------------------------------------------------
// Memuat model sekali saja. Disimpan sebagai Promise, jadi
// pemanggilan berulang tetap hanya membuat satu model.
// ------------------------------------------------------------
let janjiModel = null;
export function muatModelB() {
  if (!janjiModel) {
    janjiModel = buatModel().catch((err) => { janjiModel = null; throw err; });
  }
  return janjiModel;
}

async function buatModel() {
  const vision = await FilesetResolver.forVisionTasks(WASM_URL);
  poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
    runningMode: 'VIDEO', // memproses video frame demi frame
    numPoses: 1,          // hanya satu orang
  });
}

// ------------------------------------------------------------
// Mendeteksi bahu pada satu frame video.
// Mengembalikan null jika model belum siap, tidak ada orang, atau
// visibility bahu rendah. Jika valid, mengembalikan:
//   nilai : y rata-rata bahu dinormalisasi jarak bahu (sinyal modelB)
//   kiri, kanan : posisi bahu { x, y } (piksel), untuk digambar
// ------------------------------------------------------------
export function deteksiBahuB(video) {
  if (!poseLandmarker || video.readyState < 2) return null;

  // 1. Pose Landmarker mencari landmark tubuh
  const hasil = poseLandmarker.detectForVideo(video, performance.now());
  if (!hasil.landmarks.length) return null;

  // 2. Ambil bahu kiri (11) dan bahu kanan (12)
  const lmKiri = hasil.landmarks[0][BAHU_KIRI];
  const lmKanan = hasil.landmarks[0][BAHU_KANAN];

  // 3. Filter visibility: buang frame jika salah satu bahu kurang terlihat
  if (lmKiri.visibility < VISIBILITAS_MIN || lmKanan.visibility < VISIBILITAS_MIN) {
    return null;
  }

  // Landmark bernilai 0..1 (relatif ukuran frame), ubah ke piksel agar
  // x dan y memakai satuan yang sama.
  const W = video.videoWidth;
  const H = video.videoHeight;
  const kiri = { x: lmKiri.x * W, y: lmKiri.y * H };
  const kanan = { x: lmKanan.x * W, y: lmKanan.y * H };

  // Jarak bahu |x11 - x12| dicek dulu sebagai pembagi di langkah 5
  const jarak = Math.abs(kiri.x - kanan.x);
  if (jarak < JARAK_MIN) return null; // bahu menumpuk (badan menyamping)

  // 4. Rata-rata y bahu kiri dan kanan
  const yRata = (kiri.y + kanan.y) / 2;

  // 5. Normalisasi dengan jarak bahu
  return { nilai: yRata / jarak, kiri, kanan };
}

// ------------------------------------------------------------
// RIWAYAT GARIS BAHU
// Setiap deteksi menambah satu garis (bahu kiri - bahu kanan).
// Yang ditampilkan paling banyak MAKS_GARIS garis terakhir; jika
// sudah lebih, garis yang paling lama muncul dibuang. Garis lama
// digambar makin pudar supaya mudah dibedakan dari yang terbaru.
// ------------------------------------------------------------
const MAKS_GARIS = 10;
let riwayatGaris = []; // urut dari yang terlama ke terbaru: { kiri, kanan }

// Tambahkan garis dari satu hasil deteksi (panggil SEKALI per deteksi,
// bukan tiap frame, supaya satu deteksi hanya menghasilkan satu garis).
export function tambahGarisB(hasil) {
  if (!hasil) return;
  riwayatGaris.push({ kiri: hasil.kiri, kanan: hasil.kanan });
  if (riwayatGaris.length > MAKS_GARIS) riwayatGaris.shift(); // buang yang terlama
}

// Kosongkan riwayat (saat pindah model atau kamera ditutup)
export function resetGarisB() {
  riwayatGaris = [];
}

// ------------------------------------------------------------
// Menggambar riwayat garis, kedua bahu terbaru, dan nilai sinyal
// di canvas overlay. Canvas DIBERSIHKAN dulu tiap pemanggilan, jadi
// teks dan titik frame sebelumnya tidak menumpuk. Jika hasil null
// (frame dibuang), yang tampil hanya riwayat garis.
// ------------------------------------------------------------
export function gambarBahuB(ctx, hasil) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

  // Garis: yang terbaru paling jelas, yang terlama paling pudar
  ctx.strokeStyle = '#4da3ff';
  ctx.lineWidth = 2;
  riwayatGaris.forEach((g, i) => {
    ctx.globalAlpha = 0.15 + 0.85 * ((i + 1) / riwayatGaris.length);
    ctx.beginPath();
    ctx.moveTo(g.kiri.x, g.kiri.y);
    ctx.lineTo(g.kanan.x, g.kanan.y);
    ctx.stroke();
  });
  ctx.globalAlpha = 1;

  if (!hasil) return;

  // Titik bahu terbaru
  ctx.fillStyle = '#4da3ff';
  for (const p of [hasil.kiri, hasil.kanan]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  // Nilai sinyal terbaru (pojok kiri atas)
  ctx.font = '18px sans-serif';
  ctx.fillText(`Sinyal B: ${hasil.nilai.toFixed(3)}`, 10, 24);
}
