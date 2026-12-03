// ============================================================
// modelA.js - Seluruh pipeline pengolahan video
// ------------------------------------------------------------
// Isi file ini, berurutan:
// 1. ROI bahu       : Haar Cascade mencari wajah, kotaknya digeser ke
//                     bawah dan dilebarkan sampai menutupi bahu
// 2. Praproses      : potong ROI -> resize 320px -> grayscale -> CLAHE -> blur
// 3. Pelacakan titik: goodFeaturesToTrack + optical flow LK (OpenCV.js)
// ============================================================

// ---------- Dependency ----------
// OpenCV.js berupa script biasa (bukan ES module), jadi tidak bisa di-import.
// Script dan file cascade baru diunduh saat muatModel() dipanggil.

// OpenCV.js versi dikunci di CDN jsDelivr: tanpa redirect (docs.opencv.org/4.x
// selalu dialihkan dulu), ~30% lebih kecil (2,4 MB vs 3,4 MB terkompresi), dan
// di-cache browser selama setahun sehingga kunjungan berikutnya instan.
const OPENCV_URL = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';

// File cascade wajah dari repository resmi OpenCV (lewat CDN jsDelivr)
const CASCADE_URL =
  'https://cdn.jsdelivr.net/gh/opencv/opencv@4.10.0/data/haarcascades/haarcascade_frontalface_default.xml';
const CASCADE_FILE = 'haarcascade_frontalface_default.xml';

let cv = null; // objek OpenCV, diisi oleh muatOpenCV() (dipakai semua bagian)

// ============================================================
// BAGIAN 1: ROI BAHU (Haar Cascade, OpenCV.js)
// ============================================================

const LEBAR_DETEKSI = 320; // frame diperkecil ke lebar ini sebelum deteksi (lebih cepat)

// Ukuran ROI relatif terhadap kotak wajah hasil Haar Cascade
const ROI_LEBAR = 3.0;  // ROI selebar 3x lebar wajah agar kedua bahu tertutup
const ROI_TURUN = 1.2;  // tepi atas ROI digeser 1,2x tinggi wajah ke bawah (sekitar pangkal leher)
const ROI_TINGGI = 1.0; // tinggi ROI = 1x tinggi wajah (bahu sampai dada atas)
const MAKS_GAGAL = 5;   // deteksi gagal berturut-turut yang masih ditoleransi

let cascade = null;     // cv.CascadeClassifier, diisi oleh muatModel()
let roiTerakhir = null; // ROI deteksi sebelumnya (untuk penghalusan)
let jumlahGagal = 0;    // deteksi wajah gagal berturut-turut

// Canvas tersembunyi untuk mengecilkan frame sebelum deteksi wajah
const canvasDeteksi = document.createElement('canvas');
const ctxDeteksi = canvasDeteksi.getContext('2d', { willReadFrequently: true });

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
  await muatOpenCV(); // Haar Cascade adalah bagian dari OpenCV (lihat Bagian 3)

  const resp = await fetch(CASCADE_URL);
  if (!resp.ok) throw new Error('Gagal memuat Haar Cascade (HTTP ' + resp.status + ')');
  const data = new Uint8Array(await resp.arrayBuffer());

  // CascadeClassifier membaca file dari sistem file virtual OpenCV.js,
  // jadi file XML ditulis dulu ke sana (hapus dulu jika sisa percobaan gagal).
  try { cv.FS_unlink('/' + CASCADE_FILE); } catch { /* belum ada */ }
  cv.FS_createDataFile('/', CASCADE_FILE, data, true, false, false);

  const c = new cv.CascadeClassifier();
  if (!c.load(CASCADE_FILE)) {
    c.delete();
    throw new Error('File Haar Cascade tidak valid');
  }
  cascade = c;
}

// Mencari wajah terbesar di frame. Mengembalikan { x, y, w, h } dalam
// piksel video asli, atau null jika tidak ada wajah.
function deteksiWajah(video) {
  const skala = LEBAR_DETEKSI / video.videoWidth;
  const w = LEBAR_DETEKSI;
  const h = Math.round(video.videoHeight * skala);
  canvasDeteksi.width = w;
  canvasDeteksi.height = h;
  ctxDeteksi.drawImage(video, 0, 0, w, h);

  const rgba = cv.matFromImageData(ctxDeteksi.getImageData(0, 0, w, h));
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  cv.equalizeHist(gray, gray); // Haar Cascade lebih stabil jika kontras rata

  const wajah = new cv.RectVector();
  const minUkuran = new cv.Size(Math.round(w * 0.1), Math.round(w * 0.1));
  // parameter: gambar, hasil, scaleFactor, minNeighbors, flags, ukuran min, ukuran maks (0 = bebas)
  cascade.detectMultiScale(gray, wajah, 1.1, 4, 0, minUkuran, new cv.Size(0, 0));

  let terbesar = null;
  for (let i = 0; i < wajah.size(); i++) {
    const r = wajah.get(i);
    if (!terbesar || r.width * r.height > terbesar.width * terbesar.height) terbesar = r;
  }
  rgba.delete();
  gray.delete();
  wajah.delete();

  if (!terbesar) return null;
  return {
    x: terbesar.x / skala,
    y: terbesar.y / skala,
    w: terbesar.width / skala,
    h: terbesar.height / skala,
  };
}

// Membatasi kotak agar tidak keluar dari frame (null jika terlalu kecil)
function batasiKeFrame(r, W, H) {
  const x = Math.max(0, r.x);
  const y = Math.max(0, r.y);
  const w = Math.min(W - x, r.x + r.w - x);
  const h = Math.min(H - y, r.y + r.h - y);
  return w >= 8 && h >= 8 ? { x, y, w, h } : null;
}

// Menghitung ROI bahu dari satu frame video.
// Mengembalikan { x, y, w, h } dalam piksel video, atau null jika
// wajah (dan berarti bahu) tidak terdeteksi.
export function deteksiROIBahu(video) {
  if (!cascade || video.readyState < 2) return null;
  const W = video.videoWidth;
  const H = video.videoHeight;

  const wajah = deteksiWajah(video);
  if (!wajah) {
    // Haar Cascade sesekali gagal di satu frame walau orangnya diam.
    // ROI terakhir tetap dipakai selama gagal belum MAKS_GAGAL kali berturut-turut.
    if (++jumlahGagal > MAKS_GAGAL) roiTerakhir = null;
    return roiTerakhir && batasiKeFrame(roiTerakhir, W, H);
  }
  jumlahGagal = 0;

  // Kotak wajah digeser ke bawah (ke bahu) dan dilebarkan, tetap
  // berpusat di tengah wajah secara horizontal.
  const w = wajah.w * ROI_LEBAR;
  const baru = {
    x: wajah.x + wajah.w / 2 - w / 2,
    y: wajah.y + wajah.h * ROI_TURUN,
    w,
    h: wajah.h * ROI_TINGGI,
  };

  // Penghalusan (exponential moving average): 70% nilai lama + 30% baru
  if (roiTerakhir) {
    const a = 0.3;
    for (const k of ['x', 'y', 'w', 'h']) {
      baru[k] = roiTerakhir[k] * (1 - a) + baru[k] * a;
    }
  }
  roiTerakhir = baru;

  return batasiKeFrame(baru, W, H);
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
// ROI yang dipraproses dikunci (tidak ikut bergeser tiap deteksi).
// Optical flow membandingkan dua potongan gambar; jika kotaknya
// bergeser sedikit saja, seluruh isi potongan tampak "bergerak" dan
// gerakan palsu itu ikut masuk ke sinyal napas. Kunci baru diganti
// jika ROI hasil deteksi sudah bergeser/berubah ukuran cukup jauh.
// ------------------------------------------------------------
const BATAS_GESER = 0.15;  // pergeseran pusat > 15% lebar ROI -> kunci ulang
const BATAS_UKURAN = 0.2;  // perubahan lebar > 20% -> kunci ulang
let roiKunci = null;       // ROI yang sedang dipraproses (piksel video asli)

function perluKunciUlang(roi) {
  const k = roiKunci;
  const geserX = Math.abs(roi.x + roi.w / 2 - (k.x + k.w / 2));
  const geserY = Math.abs(roi.y + roi.h / 2 - (k.y + k.h / 2));
  return (
    Math.max(geserX, geserY) > BATAS_GESER * k.w ||
    Math.abs(roi.w - k.w) > BATAS_UKURAN * k.w
  );
}

// ------------------------------------------------------------
// Fungsi utama: ubah area ROI bahu dari satu frame video menjadi
// gambar grayscale siap analisis. Hanya ROI yang diolah.
// Mengembalikan { data, w, h, skala, roi, baru }:
//  - skala : perbandingan lebar hasil (320 px) terhadap lebar ROI asli
//  - roi   : kotak yang benar-benar dipotong (piksel video asli)
//  - baru  : true jika ROI baru saja dikunci ulang (pelacakan dimulai ulang)
// ------------------------------------------------------------
export function praproses(video, roi) {
  let baru = false;
  if (!roiKunci || perluKunciUlang(roi)) {
    roiKunci = {
      x: Math.round(roi.x),
      y: Math.round(roi.y),
      w: Math.round(roi.w),
      h: Math.round(roi.h),
    };
    baru = true;
  }
  const r = roiKunci;

  const skala = LEBAR_TARGET / r.w;
  const w = LEBAR_TARGET;
  const h = Math.max(1, Math.round(r.h * skala));

  // Potong ROI lalu resize: gambar area ROI video ke canvas kecil
  canvasKecil.width = w;
  canvasKecil.height = h;
  ctxKecil.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, w, h);
  const rgba = ctxKecil.getImageData(0, 0, w, h).data;

  let gray = keGrayscale(rgba, w * h);
  gray = clahe(gray, w, h);
  gray = blurRingan(gray, w, h);
  return { data: gray, w, h, skala, roi: r, baru };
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

const MAKS_TITIK = 100;  // jumlah maksimum titik yang dicari
const MIN_TITIK = 15;    // ambang: jika titik valid kurang dari ini, deteksi ulang titik
const TOLERANSI_DY_MIN = 1.0; // batas minimum selisih dy terhadap median (piksel)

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
function hapusPelacakan() {
  if (gambarSebelumnya) gambarSebelumnya.delete();
  if (titikSebelumnya) titikSebelumnya.delete();
  gambarSebelumnya = null;
  titikSebelumnya = null;
}

// Reset total: pelacakan dan kunci ROI praproses
export function resetTracking() {
  hapusPelacakan();
  roiKunci = null;
}

// ------------------------------------------------------------
// 1. goodFeaturesToTrack: cari titik fitur. Frame hasil praproses
// sudah berupa potongan ROI, jadi seluruh gambar dipakai (tanpa mask).
// ------------------------------------------------------------
function cariTitik(gambar) {
  const titik = new cv.Mat();
  const tanpaMask = new cv.Mat();
  // parameter: gambar, hasil, jumlah maks, kualitas minimum (0..1),
  // jarak minimum antar titik (px), mask, ukuran blok
  cv.goodFeaturesToTrack(gambar, titik, MAKS_TITIK, 0.01, 5, tanpaMask, 3);
  tanpaMask.delete();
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
//  - frame : hasil praproses() (potongan ROI grayscale lebar 320px),
//            atau null jika bahu tidak terdeteksi
// Mengembalikan { titik, medianDy }:
//  - titik    : daftar titik VALID { x0, y0, x1, y1 } (koordinat potongan ROI)
//  - medianDy : median gerakan vertikal semua titik hasil LK (piksel).
//               Ini calon sinyal napas: dada naik/turun.
// ------------------------------------------------------------
export function lacakFrame(frame) {
  // Tidak ada ROI -> mulai dari awal saat bahu terdeteksi lagi
  if (!frame) {
    resetTracking();
    return { titik: [], medianDy: 0 };
  }
  // ROI baru dikunci ulang -> potongan gambar berbeda, lacak dari awal
  if (frame.baru) hapusPelacakan();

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
    titikSebelumnya = cariTitik(gambar);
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
// Koordinat potongan ROI dibagi skala lalu digeser ke posisi ROI
// agar kembali ke koordinat video asli.
// ------------------------------------------------------------
export function gambarTitik(ctx, titik, frame) {
  const { skala, roi } = frame;
  const keX = (x) => roi.x + x / skala;
  const keY = (y) => roi.y + y / skala;
  ctx.fillStyle = '#ffd400';
  ctx.strokeStyle = '#ff3b3b';
  ctx.lineWidth = 2;
  for (const t of titik) {
    ctx.beginPath();
    ctx.moveTo(keX(t.x0), keY(t.y0));
    ctx.lineTo(keX(t.x1), keY(t.y1));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(keX(t.x1), keY(t.y1), 3, 0, Math.PI * 2);
    ctx.fill();
  }
}
