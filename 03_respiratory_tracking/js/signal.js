// ============================================================
// signal.js - Pemrosesan sinyal napas
// ------------------------------------------------------------
// Tidak ada dependency (tidak meng-import file/library lain).
//
// Masukan : modelA -> medianDy tiap frame (perpindahan vertikal dada, piksel)
//           modelB -> y bahu / jarak bahu (sudah berupa posisi)
// Keluaran: laju napas (napas per menit) dengan dua cara:
//   - FFT          : cari frekuensi dominan pada jendela geser 30 detik
//   - Hitung puncak: hitung puncak gelombang napas (sebagai pembanding)
//
// Urutan pemrosesan:
//   1. Akumulasi  : medianDy dijumlahkan -> posisi dada (modelA saja)
//   2. Resample   : frame kamera tidak tepat waktu -> sampel rata 10 Hz
//   3. Detrending : buang kemiringan/drift pelan
//   4. Band-pass  : lewatkan 0,1 - 0,7 Hz (6 - 42 napas per menit)
//   5. FFT & puncak: hitung laju napas, diperbarui tiap 1,5 detik
//   6. Grafik     : sinyal 15 detik terakhir digambar real-time
// ============================================================

// ---------- Pengaturan ----------
const FS = 10;                 // frekuensi resample (Hz)
const DURASI_JENDELA = 30;     // panjang jendela geser (detik)
const DURASI_MIN = 15;         // data minimum sebelum mulai menghitung (detik)
const INTERVAL_UPDATE = 1.5;   // hasil diperbarui tiap ... detik (1-2 detik)
const F_RENDAH = 0.1;          // batas bawah band-pass (Hz)
const F_TINGGI = 0.7;          // batas atas band-pass (Hz)
const NFFT = 2048;             // panjang FFT (zero-padding agar resolusi halus)
const JEDA_MAKS = 2;           // jika data terputus > ... detik, mulai ulang
const DURASI_GRAFIK = 15;      // lebar grafik (detik)
const DURASI_GRAFIK_MIN = 3;   // data minimum sebelum grafik muncul (detik)

// ---------- State ----------
let waktu = [];                // timestamp tiap sampel (detik)
let posisi = [];               // posisi tiap sampel (modelA: kumulatif piksel, modelB: y/jarak bahu)
let akumulasi = 0;             // jumlah medianDy sejauh ini
let updateTerakhir = -Infinity;
let jejakGrafik = null;        // sinyal terfilter terakhir untuk grafik (Float64Array)
let grafikKotor = true;        // true jika ada sampel baru sejak grafik terakhir dihitung

// Mengosongkan semua data (saat pindah model atau kamera ditutup)
export function resetSinyal() {
  waktu = [];
  posisi = [];
  akumulasi = 0;
  updateTerakhir = -Infinity;
  jejakGrafik = null;
  grafikKotor = true;
}

// ============================================================
// 1. AKUMULASI
// medianDy hanyalah perpindahan antar-frame. Dijumlahkan terus
// menerus, hasilnya posisi dada: naik-turun mengikuti napas.
// ============================================================
// Dipanggil tiap frame. Mengembalikan hasil baru jika saatnya
// diperbarui, atau null jika belum.
//   t        : waktu sekarang (detik)
//   medianDy : keluaran lacakFrame() (modelA) - berupa PERPINDAHAN,
//              jadi perlu dijumlahkan menjadi posisi.
export function tambahSampel(t, medianDy) {
  putusJikaTerputus(t);
  akumulasi += medianDy;
  return masukkan(t, akumulasi);
}

// Untuk sinyal yang SUDAH berupa posisi (modelB: y bahu / jarak bahu),
// sehingga tidak perlu dijumlahkan lagi. Pipeline setelahnya sama.
export function tambahPosisi(t, nilaiPosisi) {
  putusJikaTerputus(t);
  return masukkan(t, nilaiPosisi);
}

// Data terputus lama (mis. bahu hilang) -> mulai ulang
function putusJikaTerputus(t) {
  if (waktu.length && t - waktu[waktu.length - 1] > JEDA_MAKS) resetSinyal();
}

function masukkan(t, nilaiPosisi) {
  waktu.push(t);
  posisi.push(nilaiPosisi);
  grafikKotor = true;

  // Buang data yang sudah lebih tua dari jendela (+ sedikit cadangan)
  while (waktu.length > 1 && t - waktu[0] > DURASI_JENDELA + 2) {
    waktu.shift();
    posisi.shift();
  }

  // Perbarui hanya tiap INTERVAL_UPDATE detik, dan setelah data cukup
  if (t - waktu[0] < DURASI_MIN) return null;
  if (t - updateTerakhir < INTERVAL_UPDATE) return null;
  updateTerakhir = t;

  return hitungLajuNapas();
}

// ============================================================
// 2. RESAMPLE ke 10 Hz
// Interpolasi linear: nilai pada waktu-waktu yang berjarak tepat
// 0,1 detik dihitung dari dua sampel terdekat.
// ============================================================
function resample(t, v, durasi) {
  const tAkhir = t[t.length - 1];
  const tAwal = tAkhir - durasi;
  const n = Math.floor(durasi * FS) + 1;
  const hasil = new Float64Array(n);

  let j = 0; // penunjuk sampel asli (hanya maju, jadi cepat)
  for (let k = 0; k < n; k++) {
    const tk = tAwal + k / FS;
    while (j < t.length - 2 && t[j + 1] < tk) j++;
    const dt = t[j + 1] - t[j];
    const a = dt > 0 ? (tk - t[j]) / dt : 0;
    // clamp 0..1 agar tidak ekstrapolasi di tepi
    hasil[k] = v[j] + Math.min(1, Math.max(0, a)) * (v[j + 1] - v[j]);
  }
  return hasil;
}

// ============================================================
// 3. DETRENDING
// Cocokkan garis lurus (kuadrat terkecil) lalu kurangkan, sehingga
// drift pelan (mis. badan perlahan bergeser) tidak mengganggu.
// ============================================================
function detrend(x) {
  const n = x.length;
  let sx = 0, sy = 0, sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) {
    sx += i; sy += x[i]; sxy += i * x[i]; sxx += i * i;
  }
  const kemiringan = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const titikAwal = (sy - kemiringan * sx) / n;

  const hasil = new Float64Array(n);
  for (let i = 0; i < n; i++) hasil[i] = x[i] - (titikAwal + kemiringan * i);
  return hasil;
}

// ============================================================
// 4. BAND-PASS 0,1 - 0,7 Hz
// Dibuat dari dua filter biquad orde 2 (high-pass 0,1 Hz lalu
// low-pass 0,7 Hz), koefisien dari "RBJ Audio EQ Cookbook".
// Disaring maju lalu mundur (filtfilt) agar fasa tidak bergeser.
// ============================================================
function koefisienBiquad(jenis, fc) {
  const w0 = (2 * Math.PI * fc) / FS;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2); // Q = 1/sqrt(2) (Butterworth)

  let b0, b1, b2;
  if (jenis === 'lowpass') {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
  } else {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
  }
  const a0 = 1 + alpha;
  return {
    b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
    a1: (-2 * cos) / a0, a2: (1 - alpha) / a0,
  };
}

// Satu arah penyaringan biquad (Direct Form I)
function saringSatuArah(x, c) {
  const y = new Float64Array(x.length);
  let x1 = x[0], x2 = x[0], y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    y[i] = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x[i];
    y2 = y1; y1 = y[i];
  }
  return y;
}

// Maju lalu mundur (fasa nol)
function filtfilt(x, c) {
  const maju = saringSatuArah(x, c);
  maju.reverse();
  const mundur = saringSatuArah(maju, c);
  mundur.reverse();
  return mundur;
}

function bandPass(x) {
  // Perpanjang kedua ujung (pencerminan ganjil) agar transien filter
  // tidak merusak data di tepi jendela.
  const pad = Math.min(x.length - 1, 50);
  const panjang = new Float64Array(x.length + 2 * pad);
  for (let i = 0; i < pad; i++) {
    panjang[i] = 2 * x[0] - x[pad - i];
    panjang[panjang.length - 1 - i] = 2 * x[x.length - 1] - x[x.length - 1 - (pad - i)];
  }
  panjang.set(x, pad);

  let y = filtfilt(panjang, koefisienBiquad('highpass', F_RENDAH));
  y = filtfilt(y, koefisienBiquad('lowpass', F_TINGGI));
  return y.slice(pad, pad + x.length);
}

// ============================================================
// 5a. FFT
// Mengubah sinyal ke domain frekuensi. Puncak tertinggi pada
// rentang 0,1 - 0,7 Hz = frekuensi napas. Dikali 60 = napas/menit.
// ============================================================

// FFT radix-2 di tempat (panjang harus pangkat 2)
function fft(re, im) {
  const n = re.length;
  // Urutkan ulang indeks (bit-reversal)
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  // Gabungkan bertahap (butterfly)
  for (let len = 2; len <= n; len <<= 1) {
    const sudut = (-2 * Math.PI) / len;
    const wr = Math.cos(sudut), wi = Math.sin(sudut);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = i + k + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr;        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

// Napas per menit dari puncak spektrum FFT
function lajuDariFFT(x) {
  const n = x.length;
  const re = new Float64Array(NFFT); // sisanya 0 (zero-padding)
  const im = new Float64Array(NFFT);

  // Jendela Hann: memperhalus tepi agar spektrum tidak "bocor"
  for (let i = 0; i < n; i++) {
    re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  fft(re, im);

  // Cari bin dengan amplitudo terbesar pada rentang band-pass
  const resolusi = FS / NFFT; // Hz per bin
  const awal = Math.ceil(F_RENDAH / resolusi);
  const akhir = Math.floor(F_TINGGI / resolusi);
  const amp = (i) => Math.hypot(re[i], im[i]);

  let terbaik = awal;
  for (let i = awal; i <= akhir; i++) if (amp(i) > amp(terbaik)) terbaik = i;

  // Interpolasi parabola dengan tetangga -> frekuensi lebih presisi
  let bin = terbaik;
  if (terbaik > awal && terbaik < akhir) {
    const a = amp(terbaik - 1), b = amp(terbaik), c = amp(terbaik + 1);
    const penyebut = a - 2 * b + c;
    if (penyebut !== 0) bin += (0.5 * (a - c)) / penyebut;
  }
  return bin * resolusi * 60;
}

// ============================================================
// 5b. HITUNG PUNCAK (pembanding FFT)
// Satu puncak gelombang = satu napas. Dua syarat agar noise
// tidak ikut terhitung:
//  - tinggi puncak > 0,2 x simpangan baku sinyal
//  - jarak antar puncak minimal 1/F_TINGGI detik
// Laju = jumlah selang antar puncak / total waktu puncak pertama
// sampai terakhir.
// ============================================================
function lajuDariPuncak(x) {
  let jumlah = 0;
  for (const v of x) jumlah += v * v;
  const sd = Math.sqrt(jumlah / x.length);

  const jarakMin = Math.round(FS / F_TINGGI); // dalam sampel
  const puncak = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (x[i] > x[i - 1] && x[i] >= x[i + 1] && x[i] > 0.2 * sd) {
      const terakhir = puncak[puncak.length - 1];
      if (terakhir === undefined || i - terakhir >= jarakMin) {
        puncak.push(i);
      } else if (x[i] > x[terakhir]) {
        puncak[puncak.length - 1] = i; // terlalu dekat: simpan yang lebih tinggi
      }
    }
  }

  if (puncak.length < 2) return null; // belum cukup puncak untuk dihitung
  const detik = (puncak[puncak.length - 1] - puncak[0]) / FS;
  return ((puncak.length - 1) / detik) * 60;
}

// ============================================================
// 6. GRAFIK SINYAL NAPAS 15 DETIK TERAKHIR (real-time)
// Sinyal 15 detik terakhir diresample, di-detrend, dan di-band-pass
// seperti pipeline utama, lalu digambar di bawah video. Dipanggil
// tiap frame; sinyal hanya dihitung ulang jika ada sampel baru.
// ============================================================
function hitungJejakGrafik() {
  const n = waktu.length;
  if (n < 2) return null;
  const durasi = Math.min(DURASI_GRAFIK, waktu[n - 1] - waktu[0]);
  if (durasi < DURASI_GRAFIK_MIN) return null;
  return bandPass(detrend(resample(waktu, posisi, durasi)));
}

// ctx: konteks canvas khusus grafik (#grafikNapas, di bawah video).
// Canvas dibersihkan dan digambar ulang tiap pemanggilan.
export function gambarGrafikNapas(ctx) {
  if (grafikKotor) {
    jejakGrafik = hitungJejakGrafik();
    grafikKotor = false;
  }

  // Canvas grafik terpisah (di bawah video), jadi tidak menutupi bahu/titik
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const s = W / 640;                       // skala ukuran teks/garis
  const m = 2 * s;                         // margin
  const gw = W - 2 * m, gh = H - 2 * m;
  const gx = m, gy = m;

  ctx.clearRect(0, 0, W, H);
  ctx.save();
  // Latar & bingkai
  ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
  ctx.fillRect(gx, gy, gw, gh);
  ctx.strokeStyle = 'rgba(103, 232, 249, 0.6)';
  ctx.lineWidth = 1;
  ctx.strokeRect(gx, gy, gw, gh);

  // Garis tengah (nol) & garis bantu tiap 5 detik
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.beginPath();
  ctx.moveTo(gx, gy + gh / 2); ctx.lineTo(gx + gw, gy + gh / 2);
  for (let d = 5; d < DURASI_GRAFIK; d += 5) {
    const x = gx + (d / DURASI_GRAFIK) * gw;
    ctx.moveTo(x, gy); ctx.lineTo(x, gy + gh);
  }
  ctx.stroke();

  ctx.fillStyle = '#a5f3fc';
  ctx.font = `${12 * s}px sans-serif`;
  ctx.fillText('Sinyal napas (15 detik terakhir)', gx + 6 * s, gy + 14 * s);

  if (!jejakGrafik) {
    ctx.fillText('Mengumpulkan data...', gx + 6 * s, gy + gh / 2 - 6 * s);
    ctx.restore();
    return;
  }

  // Skala vertikal otomatis (dengan batas bawah agar noise tidak membesar)
  let maks = 1e-6;
  for (const v of jejakGrafik) maks = Math.max(maks, Math.abs(v));
  const atas = gy + 20 * s, bawah = gy + gh - 6 * s;
  const tengah = (atas + bawah) / 2, setengah = (bawah - atas) / 2;

  // Sinyal menempel di tepi kanan (waktu sekarang); sebelum 15 detik
  // terisi, bagian kiri dibiarkan kosong.
  const durasiData = (jejakGrafik.length - 1) / FS;
  const x0 = gx + gw - (durasiData / DURASI_GRAFIK) * gw;
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 2 * s;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < jejakGrafik.length; i++) {
    const x = x0 + (i / (jejakGrafik.length - 1)) * (gx + gw - x0);
    const y = tengah - (jejakGrafik[i] / maks) * setengah;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

// ============================================================
// Menjalankan seluruh pipeline pada data jendela saat ini
// ============================================================
function hitungLajuNapas() {
  const durasi = Math.min(DURASI_JENDELA, waktu[waktu.length - 1] - waktu[0]);

  const sinyal = bandPass(detrend(resample(waktu, posisi, durasi)));

  return {
    bpmFFT: lajuDariFFT(sinyal),        // napas/menit dari FFT
    bpmPuncak: lajuDariPuncak(sinyal),  // napas/menit dari hitung puncak (bisa null)
  };
}
