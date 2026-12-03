// ============================================================
// app.js - Alur utama aplikasi
// Urutan: 1) kamera  2) pilih model  3) Model A  4) Model B  5) loop utama  6) kontrol
//
// Hanya SATU model yang aktif pada satu waktu, sesuai tombol yang diklik:
//   Model A : ROI bahu + praproses + pelacakan titik (OpenCV)  -> modelA.js
//   Model B : posisi bahu (y rata-rata / jarak bahu)           -> modelB.js
// Model baru dimuat saat tombolnya pertama kali diklik, jadi model
// yang tidak dipilih tidak memakai CPU maupun memori.
// ============================================================

// ---------- Dependency ----------
import {
  muatModel, deteksiROIBahu, gambarROI,   // ROI bahu
  praproses, tampilkanFrame,              // praproses
  muatOpenCV, lacakFrame, gambarTitik, resetTracking, // pelacakan titik
} from './modelA.js';
import { muatModelB, deteksiBahuB, gambarBahuB, tambahGarisB, resetGarisB } from './modelB.js';
import { tambahSampel, tambahPosisi, resetSinyal, gambarGrafikNapas } from './signal.js'; // pemrosesan sinyal napas

// ---------- Elemen halaman & state ----------
const btnMulai = document.getElementById('btnMulai');
const btnModelA = document.getElementById('btnModelA');
const btnModelB = document.getElementById('btnModelB');
const jendelaKamera = document.getElementById('jendelaKamera');
const video = document.getElementById('video');
const overlay = document.getElementById('overlay');
const ctxOverlay = overlay.getContext('2d');
const infoNapas = document.getElementById('infoNapas');
const grafik = document.getElementById('grafikNapas');
const ctxGrafik = grafik.getContext('2d');
const pratinjau = document.getElementById('preview');
const ctxPreview = pratinjau.getContext('2d');

const TEKS_AWAL = 'Data belum cukup...';

// Deteksi bahu (MediaPipe, ~15 ms) adalah tahap terberat, sedangkan posisi
// bahu berubah pelan. Jadi model hanya dijalankan tiap N frame kamera
// (30 fps / 4 = ~7,5 kali per detik); frame lain memakai hasil terakhir.
const INTERVAL_DETEKSI_BAHU = 4;
// Pratinjau praproses (Model A) cukup diperbarui tiap N frame
const INTERVAL_PRATINJAU = 3;

let modelAktif = null;   // null (belum dipilih), 'A', atau 'B'
let modelASiap = false;  // model bahu milik modelA sudah dimuat
let opencvSiap = false;  // OpenCV sudah dimuat
let modelBSiap = false;  // model bahu milik modelB sudah dimuat
let galatDilaporkan = false; // agar error loop tidak dicetak berulang
let streamKamera = null; // stream dari kamera yang sedang aktif
let loopBerjalan = false;
let idJadwal = null;     // id callback frame berikutnya (untuk dibatalkan)
let nomorFrame = 0;      // penghitung frame kamera yang sudah diproses
let roi = null;          // Model A: ROI bahu terakhir (piksel video asli)
let sinyalB = null;      // Model B: hasil terakhir (y bahu / jarak bahu), atau null

function tampilkanGagal(err) {
  console.error('Gagal memuat:', err);
  infoNapas.textContent = 'Gagal memuat: ' + err.message;
}

// Teks status sesuai model yang dipilih dan kesiapannya
function perbaruiStatus() {
  if (!streamKamera) return;
  if (!modelAktif) infoNapas.textContent = 'Pilih Model A atau Model B';
  else if (modelAktif === 'A' && !modelASiap) infoNapas.textContent = 'Memuat Model A...';
  else if (modelAktif === 'A' && !opencvSiap) infoNapas.textContent = 'Memuat OpenCV...';
  else if (modelAktif === 'B' && !modelBSiap) infoNapas.textContent = 'Memuat Model B...';
  else infoNapas.textContent = TEKS_AWAL;
}

// ============================================================
// 1. KAMERA
// ============================================================

// Daftar perangkat video. Label/deviceId baru terisi setelah izin
// kamera pernah diberikan, jadi pada percobaan pertama bisa kosong.
async function daftarKamera() {
  const semua = await navigator.mediaDevices.enumerateDevices();
  return semua.filter((d) => d.kind === 'videoinput');
}

// Membuka satu perangkat tertentu berdasarkan deviceId.
function bukaPerangkat(deviceId) {
  return navigator.mediaDevices.getUserMedia({
    video: { deviceId: { exact: deviceId } },
  });
}

// Coba kamera default dulu. Jika gagal (mis. kamera bawaan rusak),
// coba perangkat lain satu per satu, webcam eksternal diutamakan.
async function ambilStreamKamera() {
  let errDefault;
  try {
    return await navigator.mediaDevices.getUserMedia({ video: true });
  } catch (err) {
    errDefault = err;
    console.warn('Kamera default gagal:', err.name, err.message);
    if (err.name === 'NotAllowedError') throw err; // izin ditolak
  }

  const prioritas = (d) => (/iriun|droidcam|obs|webcam|usb/i.test(d.label) ? 0 : 1);
  const perangkat = (await daftarKamera())
    .filter((d) => d.deviceId)
    .sort((a, b) => prioritas(a) - prioritas(b));

  for (const d of perangkat) {
    try {
      return await bukaPerangkat(d.deviceId);
    } catch (err) {
      console.warn('Kamera gagal dibuka:', d.label || d.deviceId, err.name, err.message);
    }
  }
  throw errDefault;
}

async function mulaiKamera() {
  if (streamKamera) return; // kamera sudah menyala
  try {
    streamKamera = await ambilStreamKamera();
    video.srcObject = streamKamera;
    jendelaKamera.classList.add('aktif');
    perbaruiStatus();
    // Loop dimulai setelah ukuran video diketahui (belum ada model aktif)
    video.onloadedmetadata = mulaiLoop;
  } catch (err) {
    alert('Tidak dapat mengakses kamera (' + err.name + '): ' + err.message);
  }
}

function hentikanKamera() {
  if (!streamKamera) return;
  loopBerjalan = false;            // hentikan loop deteksi
  batalkanJadwal();
  bersihkanStatusModel();
  modelAktif = null;               // kamera berikutnya mulai tanpa model terpilih
  pilihModelUI(null);
  infoNapas.textContent = TEKS_AWAL;
  streamKamera.getTracks().forEach((track) => track.stop());
  streamKamera = null;
  video.srcObject = null;
  jendelaKamera.classList.remove('aktif');
}

// ============================================================
// 2. PILIH MODEL (tombol Model A / Model B)
// ============================================================

// Mengosongkan semua data model sebelumnya (hasil, sinyal, memori OpenCV)
function bersihkanStatusModel() {
  resetTracking();   // bersihkan memori OpenCV (Model A)
  resetSinyal();     // kosongkan data sinyal napas
  roi = null;
  sinyalB = null;
  resetGarisB();     // kosongkan riwayat garis bahu (Model B)
  nomorFrame = 0;
  ctxOverlay.clearRect(0, 0, overlay.width, overlay.height);
  ctxGrafik.clearRect(0, 0, grafik.width, grafik.height);
}

// Menandai tombol yang aktif dan menampilkan pratinjau hanya untuk Model A
function pilihModelUI(model) {
  btnModelA.classList.toggle('aktif', model === 'A');
  btnModelB.classList.toggle('aktif', model === 'B');
  pratinjau.classList.toggle('tampil', model === 'A');
}

async function pilihModel(model) {
  if (!streamKamera || model === modelAktif) return;

  // Pindah model: buang data model lama agar tidak tercampur
  bersihkanStatusModel();
  modelAktif = model;
  galatDilaporkan = false;
  pilihModelUI(model);
  perbaruiStatus();

  // Muat HANYA yang dibutuhkan model terpilih (sekali; berikutnya instan)
  try {
    if (model === 'A') {
      await muatModel();
      modelASiap = true;
      perbaruiStatus();
      await muatOpenCV();
      opencvSiap = true;
    } else {
      await muatModelB();
      modelBSiap = true;
    }
    if (modelAktif === model) perbaruiStatus();
  } catch (err) {
    tampilkanGagal(err);
  }
}

// ============================================================
// 3. MODEL A: ROI bahu -> praproses -> lacak titik -> sinyal napas
// ============================================================
function prosesModelA() {
  if (!modelASiap) return;

  // ROI bahu: model dijalankan tiap INTERVAL_DETEKSI_BAHU frame saja
  if (nomorFrame % INTERVAL_DETEKSI_BAHU === 1) roi = deteksiROIBahu(video);
  gambarROI(ctxOverlay, roi);

  // Tahap berikutnya butuh OpenCV; selama belum siap, ROI tetap tampil
  if (!opencvSiap) return;

  // Praproses (resize 320px -> grayscale -> CLAHE -> blur)
  const frame = praproses(video);
  if (nomorFrame % INTERVAL_PRATINJAU === 0) tampilkanFrame(ctxPreview, frame);

  // ROI diubah ke skala frame 320px, lalu titik di dalamnya dilacak
  const roiKecil = roi && {
    x: roi.x * frame.skala,
    y: roi.y * frame.skala,
    w: roi.w * frame.skala,
    h: roi.h * frame.skala,
  };
  const { titik, medianDy } = lacakFrame(frame, roiKecil);
  gambarTitik(ctxOverlay, titik, frame.skala);

  // Sinyal napas: hanya saat ROI ada. medianDy berupa perpindahan,
  // jadi dijumlahkan menjadi posisi di signal.js (tambahSampel).
  if (roi) tampilkanHasil(tambahSampel(performance.now() / 1000, medianDy));
  gambarGrafikNapas(ctxGrafik); // grafik napas 15 detik terakhir (di bawah video)
}

// ============================================================
// 4. MODEL B: posisi bahu (y rata-rata / jarak bahu) -> sinyal napas
// ============================================================
function prosesModelB() {
  if (!modelBSiap) return;

  // Deteksi hanya tiap INTERVAL_DETEKSI_BAHU frame; tiap deteksi = 1 sampel
  if (nomorFrame % INTERVAL_DETEKSI_BAHU === 1) {
    sinyalB = deteksiBahuB(video); // null jika visibility bahu rendah (frame dibuang)
    // Nilainya sudah berupa posisi, jadi memakai tambahPosisi (tanpa akumulasi)
    if (sinyalB) {
      tampilkanHasil(tambahPosisi(performance.now() / 1000, sinyalB.nilai));
      tambahGarisB(sinyalB); // satu deteksi = satu garis (maks. 10, lihat modelB.js)
    }
  }
  gambarBahuB(ctxOverlay, sinyalB);
  gambarGrafikNapas(ctxGrafik); // grafik napas 15 detik terakhir (di bawah video)
}

// ============================================================
// 5. LOOP UTAMA (dijalankan tiap ada frame kamera BARU)
// ============================================================

// Menampilkan laju napas (FFT dan hitung puncak) di bawah video
function tampilkanHasil(hasil) {
  if (!hasil) return; // belum waktunya update / data belum cukup
  const fft = hasil.bpmFFT.toFixed(1);
  const puncak = hasil.bpmPuncak === null ? '-' : hasil.bpmPuncak.toFixed(1);
  infoNapas.textContent = `Model ${modelAktif} | Napas per menit: FFT ${fft} | Puncak ${puncak}`;
}

// Menjadwalkan pemrosesan untuk frame kamera berikutnya.
// requestVideoFrameCallback hanya terpanggil saat kamera mengirim frame
// baru (mis. 30 fps). requestAnimationFrame mengikuti refresh layar
// (60-144 Hz), sehingga frame yang sama akan diproses 2-5 kali: boros, dan
// menambah sampel gerakan nol ke sinyal napas.
function jadwalkanFrame() {
  if (!loopBerjalan) return;
  if ('requestVideoFrameCallback' in video) {
    idJadwal = video.requestVideoFrameCallback(loopDeteksi);
  } else {
    idJadwal = requestAnimationFrame(loopDeteksi); // cadangan untuk browser lama
  }
}

// Membatalkan callback yang sudah terjadwal, agar saat kamera dibuka
// lagi tidak ada dua loop yang berjalan bersamaan.
function batalkanJadwal() {
  if (idJadwal === null) return;
  if ('cancelVideoFrameCallback' in video) video.cancelVideoFrameCallback(idJadwal);
  else cancelAnimationFrame(idJadwal);
  idJadwal = null;
}

function loopDeteksi() {
  if (!loopBerjalan) return;
  try {
    nomorFrame++;
    if (modelAktif === 'A') prosesModelA();
    else if (modelAktif === 'B') prosesModelB();
    // modelAktif null: kamera tampil saja, tanpa pemrosesan apa pun
  } catch (err) {
    // Error di satu frame tidak boleh menghentikan seluruh loop
    if (!galatDilaporkan) {
      console.error('Error di loop deteksi:', err);
      infoNapas.textContent = 'Error: ' + (err.message || err);
      galatDilaporkan = true;
    }
  }
  jadwalkanFrame();
}

// Lebar grafik disamakan dengan lebar video yang tampil di layar
function sesuaikanLebarGrafik() {
  if (video.clientWidth) grafik.style.width = video.clientWidth + 'px';
}
window.addEventListener('resize', sesuaikanLebarGrafik);

function mulaiLoop() {
  // Samakan resolusi canvas dengan resolusi asli video
  overlay.width = video.videoWidth;
  overlay.height = video.videoHeight;
  sesuaikanLebarGrafik();
  galatDilaporkan = false;
  nomorFrame = 0;
  if (loopBerjalan) return;
  loopBerjalan = true;
  jadwalkanFrame();
}

// ============================================================
// 6. KONTROL (tombol & keyboard)
// ============================================================
btnMulai.addEventListener('click', mulaiKamera);
btnModelA.addEventListener('click', () => pilihModel('A'));
btnModelB.addEventListener('click', () => pilihModel('B'));

document.addEventListener('keydown', (e) => {
  if (e.key === 'q' || e.key === 'Q') hentikanKamera();
});
