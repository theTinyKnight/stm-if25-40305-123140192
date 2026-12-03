# Tugas Minggu 12 - Estimasi Laju Napas dari Kamera

Aplikasi web yang memperkirakan laju napas (napas per menit) dari video kamera, dengan dua model yang bisa dibandingkan. Hanya satu model yang aktif pada satu waktu (tombol **Model A** / **Model B**).

| Model | Sumber sinyal | File |
|-------|---------------|------|
| A | Gerakan vertikal titik-titik di dada (optical flow) | `js/modelA.js` |
| B | Posisi vertikal bahu dari pose landmark | `js/modelB.js` |

Setelah sinyal mentah didapat, kedua model memakai pipeline yang sama di `js/signal.js`. Alur utama dan loop ada di `js/app.js`.

## Pipeline Model A (ROI bahu + pelacakan titik)

```
Frame kamera
  -> 1. Deteksi wajah (Haar Cascade, tiap 4 frame)
  -> 2. ROI bahu (kotak wajah digeser ke bawah dan dilebarkan)
  -> 3. Praproses ROI (potong -> resize -> grayscale -> CLAHE -> blur)
  -> 4. Cari titik fitur di ROI (goodFeaturesToTrack)
  -> 5. Lacak titik (optical flow Lucas-Kanade)
  -> 6. Saring titik dengan median/MAD
  -> 7. medianDy per frame
  -> 8. Pipeline sinyal bersama
```

1. **Deteksi wajah**: Haar Cascade `haarcascade_frontalface_default.xml` (OpenCV.js) dijalankan pada frame yang diperkecil ke lebar 320 px dan di-equalize histogramnya. Jika ada lebih dari satu wajah, dipilih yang terbesar. Deteksi dijalankan tiap 4 frame; frame lain memakai hasil terakhir. Jika wajah gagal terdeteksi, ROI terakhir tetap dipakai sampai 5 kali gagal berturut-turut.
2. **ROI bahu**: kotak wajah digeser ke bawah sejauh 1,2x tinggi wajah (sekitar pangkal leher) dan dilebarkan menjadi 3x lebar wajah agar kedua bahu tertutup, dengan tinggi 1x tinggi wajah (bahu sampai dada atas). ROI dihaluskan dengan exponential moving average (70% lama + 30% baru) dan dibatasi agar tidak keluar frame.
3. **Praproses ROI**: hanya area ROI yang dipotong dari frame, lalu diperbesar/diperkecil ke lebar 320 px, diubah ke grayscale, diratakan kontrasnya dengan CLAHE (clipLimit 2, 8x8 tile), dan diberi blur Gaussian 3x3 ringan. Kotak potongan dikunci agar tidak ikut bergeser tiap deteksi (pergeseran kotak akan terbaca sebagai gerakan palsu). Kotak baru dipakai jika ROI bergeser lebih dari 15% atau lebarnya berubah lebih dari 20%; pelacakan titik lalu dimulai ulang.
4. **Cari titik**: `goodFeaturesToTrack` pada seluruh potongan ROI, maksimal 100 titik.
5. **Lacak titik**: `calcOpticalFlowPyrLK` (jendela 15x15, 3 tingkat piramida) melacak titik dari frame sebelumnya ke frame sekarang.
6. **Saring titik**: delta y tiap titik dibandingkan dengan median semua titik. Titik yang selisihnya lebih dari 3x MAD (minimal 1 px) dianggap salah lacak dan dibuang. Jika titik valid kurang dari 15, titik dicari ulang di ROI.
7. **Sinyal mentah**: median delta y titik valid (`medianDy`) adalah perpindahan dada antar-frame. Nilainya dijumlahkan terus-menerus (akumulasi) menjadi posisi dada terhadap waktu. Jika bahu hilang, pelacakan dan akumulasi dimulai ulang.
8. Lanjut ke **pipeline sinyal bersama** di bawah.

## Pipeline Model B (posisi bahu)

```
Frame kamera
  -> 1. Deteksi bahu (MediaPipe Pose, tiap 4 frame)
  -> 2. Filter visibility
  -> 3. Rata-rata y bahu
  -> 4. Normalisasi jarak bahu
  -> 5. Pipeline sinyal bersama
```

1. **Deteksi bahu**: Pose Landmarker milik Model B sendiri (mandiri dari Model A), dijalankan tiap 4 frame. Tiap deteksi menjadi satu sampel.
2. **Filter visibility**: jika visibility salah satu bahu di bawah 0,5, atau tidak ada orang, frame dibuang (tidak jadi sampel).
3. **Rata-rata y**: y bahu kiri dan kanan (dalam piksel) dirata-ratakan.
4. **Normalisasi**: y rata-rata dibagi jarak bahu `|x11 - x12|` agar sinyal tidak bergantung pada jarak orang ke kamera. Jarak bahu yang hampir nol (badan menyamping) dibuang. Hasilnya sudah berupa posisi, jadi tidak diakumulasi.
5. Lanjut ke **pipeline sinyal bersama** di bawah.

## Pipeline sinyal bersama (`js/signal.js`)

```
Posisi vs waktu
  -> Resample 10 Hz
  -> Detrending
  -> Band-pass 0,1-0,7 Hz
  -> FFT  /  Hitung puncak
  -> Napas per menit
```

1. **Jendela geser**: data disimpan maksimal 30 detik. Perhitungan baru mulai setelah ada data 15 detik, lalu diperbarui tiap 1,5 detik. Jika data terputus lebih dari 2 detik, data dikosongkan.
2. **Resample**: timestamp frame tidak rata, jadi sinyal diinterpolasi linear ke sampel rata 10 Hz.
3. **Detrending**: garis lurus (kuadrat terkecil) dikurangkan untuk membuang drift pelan.
4. **Band-pass 0,1-0,7 Hz** (6-42 napas/menit): dua filter biquad orde 2 (high-pass lalu low-pass), disaring maju-mundur (filtfilt) agar fasa tidak bergeser.
5. **Dua cara menghitung laju napas**:
   - **FFT**: jendela Hann, zero-padding ke 2048 titik, cari puncak spektrum pada 0,1-0,7 Hz (dengan interpolasi parabola), lalu dikali 60.
   - **Hitung puncak**: puncak gelombang dihitung sebagai satu napas. Puncak harus lebih tinggi dari 0,2x simpangan baku dan berjarak minimal 1/0,7 detik. Laju = jumlah selang antar-puncak / waktu dari puncak pertama sampai terakhir.
6. **Grafik**: sinyal terfilter 15 detik terakhir digambar real-time di bagian bawah video (`gambarGrafikNapas`).

## URL APP

Aplikasi web ini dapat dicoba dengan mengunduh file ZIP aplikasi web dan menjalankannya secara lokal. Aplikasi web ini juga dapat dicoba melalui URL berikut :
https://thetinyknight.github.io/stm-if25-40305-123140192/

## Cara menjalankan secara lokal (dari ZIP repository)

**Kebutuhan:** komputer dengan webcam, browser modern (Chrome atau Edge disarankan), dan **koneksi internet** (MediaPipe, model pose, dan OpenCV.js dimuat dari CDN). Python 3 untuk server lokal (atau alternatif di langkah 3).

1. **Unduh ZIP**: di halaman repository GitHub, klik **Code** -> **Download ZIP**.
2. **Ekstrak** ZIP ke sebuah folder, lalu buka folder yang berisi `index.html`. Pastikan folder `js/` ada di sebelahnya.
3. **Jalankan server lokal** di folder itu. Jangan membuka `index.html` langsung (alamat `file://`), karena browser memblokir module JavaScript dan akses kamera.
   - Dengan Python (di terminal pada folder tersebut):
     ```
     python -m http.server 8000
     ```
   - Atau di VS Code: pasang ekstensi **Live Server**, klik kanan `index.html` -> **Open with Live Server**.
4. **Buka browser** ke `http://localhost:8000` (alamat `localhost` dianggap aman, jadi kamera boleh diakses).
5. Klik **Mulai Kamera** dan **izinkan** akses kamera.
6. Pilih **Model A** atau **Model B**. Pemuatan pertama butuh beberapa detik (Model A juga memuat OpenCV, ~2,4 MB).
7. Ikuti petunjuk posisi di bawah dan tunggu sekitar **15 detik** sampai angka napas per menit muncul. Grafik sinyal 15 detik terakhir tampil di bawah video.
8. Tekan **Q** untuk menutup kamera. Hentikan server dengan `Ctrl+C` di terminal.

**Jika bermasalah:**
- Kamera tidak menyala: cek izin kamera di browser, dan pastikan tidak dipakai aplikasi lain (Zoom, Meet, dll.).
- Tulisan "Gagal memuat": periksa koneksi internet, lalu muat ulang halaman.
- Port 8000 sudah terpakai: ganti angkanya, mis. `python -m http.server 8080`.

## Petunjuk penggunaan

- Duduk tegak menghadap kamera, rileks, dan diam.
- Jarak sekitar 0,5-1 m, kamera sejajar dada.
- Kedua bahu dan dada atas harus terlihat utuh di dalam bingkai, dengan cahaya cukup.
- Tekan **Q** untuk menutup kamera.

## Tabel Pengujian

Pengujian dilakukan oleh mahasiswa dengan cara membandingkan jumlah **napas per menit** hasil perhitungan manual dan hasil perhitungan aplikasi web. Berikut tabel pengujian yang telah dilakukan.

| Metode | Scene | Manual | Model (FFT) |
|:------:|:-----:|:------:|:-----------:|
| A | 1 | 13 | 11,5 |
| A | 2 | 19 | 18,6 |
| B | 1 | 12 | 11,4 |
| B | 2 | 30 | 28,6 |

## Kesimpulan



## Keterbatasan



## *Note

Kode aplikasi web di folder ini ditulis oleh Claude (asisten AI dari Anthropic). Mahasiswa hanya merancang pipeline dari model-model yang digunakan (Model A, Model B, dan pengolahan sinyal).
