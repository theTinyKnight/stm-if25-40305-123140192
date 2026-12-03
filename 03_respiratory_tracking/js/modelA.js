// ============================================================
// modelA.js - Seluruh pipeline pengolahan video
// ------------------------------------------------------------
// Isi file ini, berurutan:
// 1. ROI bahu       : MediaPipe Pose mencari bahu, lalu dibuat kotak ROI
// 2. Praproses      : resize 320px -> grayscale -> CLAHE -> blur ringan
// 3. Pelacakan titik: goodFeaturesToTrack + optical flow LK (OpenCV.js)
// ============================================================

// --- Dependency (di-import paling atas) ---
import {
  FilesetResolver,
  PoseLandmarker,
} from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';

const MEDIAPIPE_WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
const MODEL_POSE_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

// Indeks landmark MediaPipe Pose
const BAHU_KIRI = 11;
const BAHU_KANAN = 12;

let poseLandmarker = null; // objek model, diisi oleh muatModel()
let roiTerakhir = null;    // ROI frame sebelumnya (untuk penghalusan)

// Memuat model sekali saja. Hasil berupa Promise yang disimpan, jadi
// pemanggilan berulang (mis. tombol Model A diklik lagi setelah pindah
// model) tetap hanya membuat SATU model.
let janjiModel = null;
export function muatModel() {
  if (!janjiModel) {
    janjiModel = buatModel().catch((err) => { janjiModel = null; throw err; });
  }
  return janjiModel;
}

async function buatModel() {
  const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_URL);
  poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
    // CPU dipilih walau GPU ~2x lebih cepat (8 vs 16 ms per frame):
    // inisialisasi GPU membekukan halaman ~3 detik. Karena deteksi bahu
    // hanya dijalankan beberapa kali per detik (lihat app.js), CPU cukup.
    baseOptions: { modelAssetPath: MODEL_POSE_URL, delegate: 'CPU' },
    runningMode: 'VIDEO', // mode untuk memproses video frame demi frame
    numPoses: 1,          // hanya satu orang
  });
}

// Menghitung ROI bahu dari satu frame video.
// Mengembalikan { x, y, w, h } dalam piksel video, atau null jika
// bahu tidak terdeteksi.
export function deteksiROIBahu(video) {
  if (!poseLandmarker || video.readyState < 2) return null;

  const hasil = poseLandmarker.detectForVideo(video, performance.now());
  if (!hasil.landmarks.length) {
    roiTerakhir = null;
    return null;
  }

  const kiri = hasil.landmarks[0][BAHU_KIRI];
  const kanan = hasil.landmarks[0][BAHU_KANAN];

  // Landmark bernilai 0..1 (relatif ukuran frame), ubah ke piksel
  const W = video.videoWidth;
  const H = video.videoHeight;
  const x1 = kiri.x * W, y1 = kiri.y * H;
  const x2 = kanan.x * W, y2 = kanan.y * H;

  const lebarBahu = Math.abs(x1 - x2);
  const tengahX = (x1 + x2) / 2;
  const tengahY = (y1 + y2) / 2;

  // Kotak ROI: sedikit lebih lebar dari jarak bahu, mulai sedikit
  // di atas garis bahu hingga ke dada bagian atas.
  const w = lebarBahu * 1.2;
  const h = lebarBahu * 0.6;
  const baru = {
    x: tengahX - w / 2,
    y: tengahY - lebarBahu * 0.2,
    w,
    h,
  };

  // Penghalusan (exponential moving average): 70% nilai lama + 30% baru
  if (roiTerakhir) {
    const a = 0.3;
    for (const k of ['x', 'y', 'w', 'h']) {
      baru[k] = roiTerakhir[k] * (1 - a) + baru[k] * a;
    }
  }
  roiTerakhir = baru;

  // Batasi agar kotak tidak keluar dari frame
  const x = Math.max(0, baru.x);
  const y = Math.max(0, baru.y);
  return {
    x,
    y,
    w: Math.min(W - x, baru.w),
    h: Math.min(H - y, baru.h),
  };
}

// Menggambar kotak ROI di canvas yang menimpa video.
export function gambarROI(ctx, roi) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  if (!roi) return;

  ctx.strokeStyle = '#00ff66';
  ctx.lineWidth = 3;
  ctx.strokeRect(roi.x, roi.y, roi.w, roi.h);

  ctx.fillStyle = '#00ff66';
  ctx.font = '16px sans-serif';
  ctx.fillText('ROI Bahu', roi.x, Math.max(16, roi.y - 6));
}

// ============================================================
// BAGIAN 2: PRAPROSES (resize, grayscale, CLAHE, blur)
// ============================================================

const LEBAR_TARGET = 320; // lebar frame setelah resize (piksel)

// Canvas tersembunyi untuk mengecilkan frame video
const canvasKecil = document.createElement('canvas');
const ctxKecil = canvasKecil.getContext('2d', { willReadFrequently: true });

// ------------------------------------------------------------
// Grayscale: gabungkan R,G,B jadi satu nilai kecerahan.
// Bobot 0.299/0.587/0.114 mengikuti sensitivitas mata manusia.
// ------------------------------------------------------------
function keGrayscale(rgba, jumlahPiksel) {
  const gray = new Uint8Array(jumlahPiksel);
  for (let i = 0; i < jumlahPiksel; i++) {
    gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  return gray;
}

// ------------------------------------------------------------
// CLAHE (Contrast Limited Adaptive Histogram Equalization)
// Meratakan kontras secara lokal: gambar dibagi menjadi kotak-kotak
// (tile), tiap tile diratakan histogramnya, tetapi dibatasi
// (clipLimit) agar noise tidak ikut menguat berlebihan.
// ------------------------------------------------------------
function clahe(gray, w, h, clipLimit = 2.0, tiles = 8) {
  const tw = Math.ceil(w / tiles); // lebar satu tile
  const th = Math.ceil(h / tiles); // tinggi satu tile
  const nx = Math.ceil(w / tw);    // jumlah tile horizontal
  const ny = Math.ceil(h / th);    // jumlah tile vertikal

  // 1) Untuk tiap tile, bangun tabel pemetaan nilai lama -> nilai baru (LUT)
  const lut = [];
  for (let ty = 0; ty < ny; ty++) {
    for (let tx = 0; tx < nx; tx++) {
      const hist = new Float32Array(256);
      const x0 = tx * tw, x1 = Math.min(w, x0 + tw);
      const y0 = ty * th, y1 = Math.min(h, y0 + th);
      const n = (x1 - x0) * (y1 - y0);

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) hist[gray[y * w + x]]++;
      }

      // Potong histogram di atas batas, sisanya dibagi rata ke semua bin
      const batas = Math.max(1, (clipLimit * n) / 256);
      let sisa = 0;
      for (let i = 0; i < 256; i++) {
        if (hist[i] > batas) {
          sisa += hist[i] - batas;
          hist[i] = batas;
        }
      }
      const tambah = sisa / 256;

      // Distribusi kumulatif -> LUT
      const tabel = new Uint8Array(256);
      let kum = 0;
      for (let i = 0; i < 256; i++) {
        kum += hist[i] + tambah;
        tabel[i] = Math.min(255, Math.round((kum / n) * 255));
      }
      lut.push(tabel);
    }
  }

  // 2) Terapkan LUT per piksel. Agar tidak ada garis batas antar-tile,
  //    nilai dihitung dengan interpolasi dari 4 tile terdekat.
  const out = new Uint8Array(w * h);
  const ambil = (tx, ty) =>
    lut[Math.min(ny - 1, Math.max(0, ty)) * nx + Math.min(nx - 1, Math.max(0, tx))];

  for (let y = 0; y < h; y++) {
    const fy = y / th - 0.5;
    const ty0 = Math.floor(fy);
    const ay = fy - ty0;
    for (let x = 0; x < w; x++) {
      const fx = x / tw - 0.5;
      const tx0 = Math.floor(fx);
      const ax = fx - tx0;
      const v = gray[y * w + x];

      const atas = ambil(tx0, ty0)[v] * (1 - ax) + ambil(tx0 + 1, ty0)[v] * ax;
      const bawah = ambil(tx0, ty0 + 1)[v] * (1 - ax) + ambil(tx0 + 1, ty0 + 1)[v] * ax;
      out[y * w + x] = atas * (1 - ay) + bawah * ay;
    }
  }
  return out;
}

// ------------------------------------------------------------
// Blur Gaussian 3x3 (kernel 1-2-1), dikerjakan horizontal lalu
// vertikal. "Sedikit" blur: cukup menghaluskan noise kamera.
// ------------------------------------------------------------
function blurRingan(gray, w, h) {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);

  // Horizontal (tepi gambar memakai piksel terdekat)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const kiri = gray[y * w + Math.max(0, x - 1)];
      const tengah = gray[y * w + x];
      const kanan = gray[y * w + Math.min(w - 1, x + 1)];
      tmp[y * w + x] = (kiri + 2 * tengah + kanan) / 4;
    }
  }
  // Vertikal
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const atas = tmp[Math.max(0, y - 1) * w + x];
      const tengah = tmp[y * w + x];
      const bawah = tmp[Math.min(h - 1, y + 1) * w + x];
      out[y * w + x] = (atas + 2 * tengah + bawah) / 4;
    }
  }
  return out;
}

// ------------------------------------------------------------
// Fungsi utama: ubah satu frame video menjadi frame grayscale
// siap analisis. Mengembalikan { data, w, h, skala } dengan
// skala = perbandingan ukuran baru terhadap ukuran video asli
// (dipakai untuk menyesuaikan koordinat ROI).
// ------------------------------------------------------------
export function praproses(video) {
  const skala = LEBAR_TARGET / video.videoWidth;
  const w = LEBAR_TARGET;
  const h = Math.round(video.videoHeight * skala);

  // Resize: gambar video ke canvas kecil
  canvasKecil.width = w;
  canvasKecil.height = h;
  ctxKecil.drawImage(video, 0, 0, w, h);
  const rgba = ctxKecil.getImageData(0, 0, w, h).data;

  let gray = keGrayscale(rgba, w * h);
  gray = clahe(gray, w, h);
  gray = blurRingan(gray, w, h);
  return { data: gray, w, h, skala };
}

// Menampilkan frame grayscale ke sebuah canvas (untuk pengecekan visual)
export function tampilkanFrame(ctx, frame) {
  ctx.canvas.width = frame.w;
  ctx.canvas.height = frame.h;
  const img = ctx.createImageData(frame.w, frame.h);
  for (let i = 0; i < frame.data.length; i++) {
    const v = frame.data[i];
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// ============================================================
// BAGIAN 3: PELACAKAN TITIK DI ROI (OpenCV.js)
// ============================================================

// Versi dikunci di CDN jsDelivr: tanpa redirect (docs.opencv.org/4.x selalu
// dialihkan dulu), ~30% lebih kecil (2,4 MB vs 3,4 MB terkompresi), dan
// di-cache browser selama setahun sehingga kunjungan berikutnya instan.
const OPENCV_URL = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';

const MAKS_TITIK = 100;  // jumlah maksimum titik yang dicari
const MIN_TITIK = 15;    // ambang: jika titik valid kurang dari ini, deteksi ulang titik
const TOLERANSI_DY_MIN = 1.0; // batas minimum selisih dy terhadap median (piksel)

let cv = null;           // objek OpenCV (diisi oleh muatOpenCV)
let gambarSebelumnya = null; // frame grayscale sebelumnya (cv.Mat)
let titikSebelumnya = null;  // posisi titik di frame sebelumnya (cv.Mat Nx1, 2 kanal)
let ukuranJendela = null;    // parameter LK (dibuat sekali di lacakTitik)
let kriteria = null;

// ------------------------------------------------------------
// Memuat OpenCV.js dari CDN (ukurannya besar, jadi hanya sekali)
// ------------------------------------------------------------
let janjiOpenCV = null; // agar OpenCV tidak dimuat dua kali (mis. kamera dibuka-tutup)
export function muatOpenCV() {
  if (!janjiOpenCV) {
    janjiOpenCV = unduhOpenCV().catch((err) => { janjiOpenCV = null; throw err; });
  }
  return janjiOpenCV;
}

// PENTING: fungsi async ini sengaja TIDAK mengembalikan objek cv.
// Objek OpenCV punya method .then() sehingga dianggap "thenable".
// Jika dikembalikan dari fungsi async (atau di-await), browser akan
// memanggil cv.then() berulang tanpa henti -> halaman macet total.
async function unduhOpenCV() {
  if (cv) return;

  // Sisipkan <script> OpenCV.js lalu tunggu selesai diunduh
  await new Promise((selesai, gagal) => {
    const s = document.createElement('script');
    s.src = OPENCV_URL;
    s.async = true;
    s.onload = selesai;
    s.onerror = () => gagal(new Error('Gagal memuat OpenCV.js'));
    document.head.appendChild(s);
  });

  // Tergantung versi, window.cv berupa Promise atau objek yang masih
  // menyiapkan WebAssembly. Tunggu sampai cv.Mat tersedia (tanda siap),
  // dengan polling agar halaman tetap responsif selama menunggu.
  // Untuk versi Promise, hasilnya diambil lewat callback (bukan await)
  // dengan alasan yang sama seperti di atas.
  let lib = window.cv;
  if (lib instanceof Promise) lib.then((m) => { lib = m; });
  const mulai = Date.now();
  while (!lib || !lib.Mat) {
    if (Date.now() - mulai > 120000) throw new Error('OpenCV.js terlalu lama dimuat');
    await new Promise((r) => setTimeout(r, 50));
  }
  cv = lib;
}

// ------------------------------------------------------------
// Mengubah frame hasil praproses ({ data, w, h }) menjadi cv.Mat
// ------------------------------------------------------------
function keMat(frame) {
  const mat = new cv.Mat(frame.h, frame.w, cv.CV_8UC1);
  mat.data.set(frame.data);
  return mat;
}

// Membersihkan memori OpenCV (Mat tidak dibersihkan otomatis oleh JS)
export function resetTracking() {
  if (gambarSebelumnya) gambarSebelumnya.delete();
  if (titikSebelumnya) titikSebelumnya.delete();
  gambarSebelumnya = null;
  titikSebelumnya = null;
}

// ------------------------------------------------------------
// 1. goodFeaturesToTrack: cari titik fitur HANYA di dalam ROI.
// Caranya memakai mask: area ROI putih (255), sisanya hitam (0).
// ------------------------------------------------------------
function cariTitik(gambar, roi) {
  const mask = cv.Mat.zeros(gambar.rows, gambar.cols, cv.CV_8UC1);
  cv.rectangle(
    mask,
    new cv.Point(Math.round(roi.x), Math.round(roi.y)),
    new cv.Point(Math.round(roi.x + roi.w), Math.round(roi.y + roi.h)),
    new cv.Scalar(255),
    -1 // -1 = isi penuh
  );

  const titik = new cv.Mat();
  // parameter: gambar, hasil, jumlah maks, kualitas minimum (0..1),
  // jarak minimum antar titik (px), mask, ukuran blok
  cv.goodFeaturesToTrack(gambar, titik, MAKS_TITIK, 0.01, 5, mask, 3);
  mask.delete();
  return titik;
}

// ------------------------------------------------------------
// 2. calcOpticalFlowPyrLK: lacak titik dari frame sebelumnya ke
// frame sekarang. Mengembalikan titik yang berhasil dilacak.
// ------------------------------------------------------------
function lacakTitik(gambar) {
  const titikBaru = new cv.Mat();
  const status = new cv.Mat(); // 1 = titik berhasil dilacak
  const galat = new cv.Mat();
  // Parameter LK dibuat sekali saja (tidak perlu dibuat ulang tiap frame)
  if (!ukuranJendela) {
    ukuranJendela = new cv.Size(15, 15); // area pencarian tiap titik
    kriteria = new cv.TermCriteria(cv.TermCriteria_EPS | cv.TermCriteria_COUNT, 10, 0.03);
  }

  // maxLevel 2 = pakai 3 tingkat piramida gambar (menangani gerakan lebih besar)
  cv.calcOpticalFlowPyrLK(
    gambarSebelumnya, gambar, titikSebelumnya, titikBaru,
    status, galat, ukuranJendela, 2, kriteria
  );

  // Simpan hanya titik yang statusnya 1
  const hasil = [];
  for (let i = 0; i < status.rows; i++) {
    if (status.data[i] === 1) {
      hasil.push({
        x0: titikSebelumnya.data32F[i * 2],
        y0: titikSebelumnya.data32F[i * 2 + 1],
        x1: titikBaru.data32F[i * 2],
        y1: titikBaru.data32F[i * 2 + 1],
      });
    }
  }

  titikBaru.delete();
  status.delete();
  galat.delete();
  return hasil;
}

// Membuat cv.Mat titik dari daftar koordinat {x, y}
function titikKeMat(daftar) {
  const arr = [];
  for (const t of daftar) arr.push(t.x, t.y);
  return cv.matFromArray(daftar.length, 1, cv.CV_32FC2, arr);
}

// Median dari sebuah daftar angka (lebih tahan terhadap nilai ekstrem
// dibanding rata-rata)
function median(angka) {
  if (!angka.length) return 0;
  const urut = [...angka].sort((a, b) => a - b);
  const tengah = Math.floor(urut.length / 2);
  return urut.length % 2 ? urut[tengah] : (urut[tengah - 1] + urut[tengah]) / 2;
}

// ------------------------------------------------------------
// Memilih titik yang VALID memakai median delta y.
// delta y = gerakan vertikal satu titik antar-frame (y1 - y0).
// Semua titik di dada seharusnya bergerak mirip (naik/turun
// bersama saat bernapas). Titik yang delta y-nya jauh dari median
// kemungkinan salah lacak (noise/lompat), jadi dibuang.
// Batas "jauh" = 3 x MAD (median selisih absolut), minimal
// TOLERANSI_DY_MIN agar tidak terlalu ketat saat gerakan kecil.
// Mengembalikan { valid, medianDy }.
// ------------------------------------------------------------
function saringDenganMedian(titik) {
  const medianDy = median(titik.map((t) => t.y1 - t.y0));
  const mad = median(titik.map((t) => Math.abs(t.y1 - t.y0 - medianDy)));
  const batas = Math.max(TOLERANSI_DY_MIN, 3 * mad);
  const valid = titik.filter((t) => Math.abs(t.y1 - t.y0 - medianDy) <= batas);
  return { valid, medianDy };
}

// ------------------------------------------------------------
// Dipanggil tiap frame.
//  - frame : hasil praproses() (grayscale 320px)
//  - roi   : kotak ROI dalam koordinat frame yang sudah di-resize
//            (atau null jika bahu tidak terdeteksi)
// Mengembalikan { titik, medianDy }:
//  - titik    : daftar titik VALID { x0, y0, x1, y1 }
//  - medianDy : median gerakan vertikal semua titik valid (piksel).
//               Ini calon sinyal napas: dada naik/turun.
// ------------------------------------------------------------
export function lacakFrame(frame, roi) {
  // Tidak ada ROI -> mulai dari awal saat bahu terdeteksi lagi
  if (!roi) {
    resetTracking();
    return { titik: [], medianDy: 0 };
  }

  const gambar = keMat(frame);
  let titik = [];
  let medianDy = 0;

  // Lacak titik dari frame sebelumnya (frame pertama belum punya pembanding).
  // rows > 0: goodFeaturesToTrack bisa saja tidak menemukan titik sama sekali
  // (mis. baju polos), dan LK akan error jika diberi daftar titik kosong.
  if (titikSebelumnya && titikSebelumnya.rows > 0) {
    const hasil = saringDenganMedian(lacakTitik(gambar));
    titik = hasil.valid;
    medianDy = hasil.medianDy;
  }

  // Titik untuk frame berikutnya: pakai posisi terbaru titik valid,
  // atau DETEKSI ULANG di ROI jika titik valid di bawah ambang.
  if (titikSebelumnya) titikSebelumnya.delete();
  if (titik.length < MIN_TITIK) {
    titikSebelumnya = cariTitik(gambar, roi);
  } else {
    titikSebelumnya = titikKeMat(titik.map((t) => ({ x: t.x1, y: t.y1 })));
  }

  // Frame sekarang menjadi "frame sebelumnya" untuk iterasi berikutnya
  if (gambarSebelumnya) gambarSebelumnya.delete();
  gambarSebelumnya = gambar;

  return { titik, medianDy };
}

// ------------------------------------------------------------
// Menggambar titik dan arah geraknya di canvas overlay.
// Koordinat dibagi skala agar kembali ke ukuran video asli.
// ------------------------------------------------------------
export function gambarTitik(ctx, titik, skala) {
  ctx.fillStyle = '#ffd400';
  ctx.strokeStyle = '#ff3b3b';
  ctx.lineWidth = 2;
  for (const t of titik) {
    ctx.beginPath();
    ctx.moveTo(t.x0 / skala, t.y0 / skala);
    ctx.lineTo(t.x1 / skala, t.y1 / skala);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(t.x1 / skala, t.y1 / skala, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}
