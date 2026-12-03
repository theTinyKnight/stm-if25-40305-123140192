# Tugas Minggu 12 - Estimasi Laju Napas dari Kamera

Aplikasi web yang memperkirakan laju napas (napas per menit) dari video kamera, dengan dua model yang bisa dibandingkan. Hanya satu model yang aktif pada satu waktu (tombol **Model A** / **Model B**).

| Model | Sumber sinyal | File |
|-------|---------------|------|
| A | Gerakan vertikal titik-titik di dada (optical flow) | `js/modelA.js` |
| B | Posisi vertikal bahu dari pose landmark | `js/modelB.js` |

Setelah sinyal mentah didapat, kedua model memakai pipeline yang sama di `js/signal.js`. Alur utama dan loop ada di `js/app.js`.

**Privasi:** seluruh pemrosesan video berjalan di browser pengguna. Video kamera tidak disimpan dan tidak dikirim ke server mana pun.

## Rancangan Pipeline

### Pipeline Model A (ROI bahu + pelacakan titik)

![Gambar 1 - Pipeline Model A](img/Model%20A.png)

1. **Deteksi wajah**: Deteksi wajah menggunakan `Haar Cascade` yang dijalankan setiap 4 frame. Haar Cascade dipilih karena ringan digunakan. Sehingga model dapat berjalan di browser dengan lancar.
2. **ROI bahu**: Setelah wajah terdeteksi, ROI digeser ke bawah sejauh 1,2x tinggi wajah (sekitar pangkal leher) dan lebarnya diubah menjadi 3x lebar wajah dengan pusat tetap di tengah wajah. Hal tersebut dilakukan agar ROI berpindah dari wajah ke daerah bahu hingga dada.
3. **Praproses ROI**: ROI dipindahkan ke kanvas tersembunyi dengan ukuran lebar 320px serta dibuat menjadi grayscale agar proses berikutnya menjadi lebih cepat. Kemudian, kanvas tersembunyi tersebut disesuaikan dengan `CLAHE` dan `Gaussian blur` agar nantinya ketika terjadi perubahan intensitas cahaya, titik tidak mudah hilang. 
4. **Cari titik**: Model A mencari titik menggunakan fungsi `goodFeaturesToTrack` pada seluruh potongan ROI dengan maksimal 100 titik. Jumlah maksimal tersebut digunakan agar model dapat menangkap sinyal napas dengan lebih akurat.
5. **Lacak titik**: Model akan melacak titik dari frame sebelumnya ke frame sekarang menggunakan `calcOpticalFlowPyrLK`. Penggunakan `calcOpticalFlowPyrLK` didasari oleh kecilnya gerakan dada saat bernapas. Sehingga gerakan dada yang kurang dari 1 piksel per frame tersebut tetap dapat terbaca oleh model.
6. **Saring titik**: Penyaringan titik pada model A menggunakan Median Absolute Deviation (MAD). Penyaringan dilakukan agar titik yang salah lacak tidak dibawa ke frame berikutnya.
7. **Sinyal mentah**: Setelah itu semua, model mendapatkan nilai titik dan median delta y per frame.
8. Lanjut ke **pengolahan sinyal** di bawah.

### Pipeline Model B (posisi bahu)

![Gambar 2 - Pipeline Model B](img/Model%20B.png)

1. **Deteksi bahu**: Model B mendeteksi bahu (titik 11 untuk bahu kiri dan titik 12 untuk bahu kanan) menggunakan `Pose Landmarker` yang dijalankan setiap 4 frame. `Pose Landmarker` yang digunakan adalah varian lite sehingga dapat berjalan di peramban dengan lancar. 
2. **Filter visibility**: Model membuang frame jika terdapat visibility keyakinan terlihat salah satu bahu di bawah 0,5. Hal tersebut dilakukan agar tidak ada lonjakan sinyal palsu yang merusak laju napas.
3. **Rata-rata y**: Nilai y bahu kiri dan kanan dirata-ratakan agar mengurangi noise dan model B dapat mengetahui gerakan yang bukan gerakan bernapas.
4. **Normalisasi**: Model B akan menormalisasi nilai (nilai = y_rata-rata / jarak_antar_bahu) agar sinyal tidak bergantung pada jarak orang ke kamera. 
5. Lanjut ke **pengolahan sinyal** di bawah.

### Pengolahan Sinyal (FFT dan puncak)

![Gambar 3 - Pengolahan Sinyal](img/Pengolahan%20Sinyal.png)

1. **Jendela grafik napas**: Aplikasi web ini juga menampilkan grafik sinyal napas selama 15 detik terakhir, sedangkan laju napas dihitung dari data 30 detik terakhir.
2. **Resample**: Jarak antar-sampel asli tidak rata. Oleh karena itu, dibuat titik sampel baru setiap 0,1 detik yang membuat terdapat 10 titik sampel dalam 1 detik (10 Hz).
3. **Detrending**: Menyesuaikan sinyal dengan metode regresi linier akan membuang kemiringan pelan (kemiringan yang terjadi akibat tubuh pengguna bergerak sedikit) yang dapat menyebabkan ketidakakuratan dalam perhitungan sinyal.
4. **Band-pass 0,1-0,7 Hz**: `Band-pass` digunakan untuk menyaring frekuensi tempat napas berada dan membuang sisanya. `Band-pass` dilakukan agar laju napas per menit tidak melompat-lompat nilainya. 
5. **Dua cara menghitung laju napas**:
   - **FFT**: Ujung sinyal akan disesuaikan dengan menggunakan jendela Hann. Setelah itu, dilakukan zero-padding ke 2048 titik, lalu mencari puncak spektrum pada 0,1-0,7 Hz dengan interpolasi parabola, dan dikali 60.
   - **Hitung puncak**: Puncak gelombang dihitung sebagai satu napas. Puncak harus lebih tinggi dari 0,2x simpangan baku dan berjarak minimal 1/0,7 detik. Laju napas per menit didapatkan dari membagi jumlah selang antar-puncak dengan waktu dari puncak pertama sampai terakhir.
6. **Napas per Menit**: Setelah itu, didapatkan laju napas per menit yang dihitung menggunakan FFT dan hitung puncak.

## Parameter Penting

| Bagian | Parameter | Nilai |
|--------|-----------|-------|
| Umum | Interval deteksi (wajah / bahu) | tiap 4 frame |
| Model A | Ukuran ROI bahu (relatif terhadap wajah) | lebar 3x, turun 1,2x, tinggi 1x |
| Model A | Toleransi wajah gagal terdeteksi | 5 kali berturut-turut |
| Model A | Lebar ROI setelah resize | 320 px |
| Model A | CLAHE | clipLimit 2.0, grid 8x8 |
| Model A | `goodFeaturesToTrack` | maks. 100 titik, kualitas 0,01, jarak min. 5 px |
| Model A | Ambang deteksi ulang titik | < 15 titik valid |
| Model A | `calcOpticalFlowPyrLK` | jendela 15x15, 3 tingkat piramida |
| Model A | Batas saring titik | \|dy - median\| > max(1 px, 3x MAD) |
| Model B | Model pose | `pose_landmarker_lite` (CPU, 1 orang) |
| Model B | Visibility minimum bahu | 0,5 |
| Sinyal | Frekuensi resample | 10 Hz |
| Sinyal | Jendela analisis / data minimum | 30 detik / 15 detik |
| Sinyal | Interval pembaruan hasil | 1,5 detik |
| Sinyal | Band-pass | 0,1-0,7 Hz (6-42 napas per menit) |
| Sinyal | Panjang FFT | 2048 titik (zero-padding) |
| Sinyal | Syarat puncak | > 0,2x simpangan baku, jarak min. 1,4 detik |
| Sinyal | Batas data terputus (reset) | 2 detik |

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

## Video Demo

Video demo aplikasi web dapat dilihat melalui link berikut :
https://youtu.be/cr51Xt95QAc

## Tabel Pengujian

Pengujian dilakukan oleh mahasiswa dengan cara membandingkan jumlah **napas per menit** hasil perhitungan manual dan hasil perhitungan aplikasi web. Berikut tabel pengujian yang telah dilakukan.

| Metode | Scene | Manual | Model (FFT) |
|:------:|:-----:|:------:|:-----------:|
| A | 1 | 13 | 11,5 |
| A | 2 | 19 | 18,6 |
| B | 1 | 12 | 11,4 |
| B | 2 | 30 | 28,6 |

## Keterbatasan

**Model A**
- Haar Cascade hanya mendeteksi wajah frontal. Wajah menoleh, menunduk, atau tertutup dapat membuat ROI hilang.
- Letak ROI bahu ditebak dengan rasio tetap terhadap wajah, sehingga bisa meleset pada postur atau sudut kamera yang berbeda.
- Optical flow membutuhkan tekstur. Pada baju polos atau cahaya redup, titik yang ditemukan sedikit dan sinyal menjadi lemah.
- Sinyal berasal dari akumulasi perpindahan, sehingga bias kecil dapat menumpuk menjadi drift.

**Model B**
- Hanya memakai 2 titik (bahu kiri dan kanan), sehingga jitter landmark mudah tercampur dengan gerakan napas yang hanya beberapa piksel.
- Frame dibuang jika visibility bahu rendah, sehingga jumlah sampel berkurang (dan sinyal di-reset jika terputus lebih dari 2 detik).
- Deteksi tiap 4 frame menghasilkan sampel sekitar 7,5 per detik, lebih sedikit dibanding Model A.

**Pengolahan sinyal**
- Hasil pertama baru muncul setelah 15 detik, dan resolusi frekuensi terbatas oleh panjang jendela (sekitar 2 napas per menit pada jendela 30 detik).
- FFT selalu menghasilkan angka meskipun tidak ada napas yang jelas, karena puncak noise terbesar tetap terpilih.
- Napas di luar rentang 6-42 napas per menit tidak dapat diukur karena dibuang oleh band-pass.
- Gerakan tubuh seperti berbicara atau menggeser badan pada frekuensi napas tidak dapat dipisahkan dari sinyal napas.

## Kesimpulan

Kedua model dapat memperkirakan laju napas dengan selisih sekitar 0,4-1,5 napas per menit dari perhitungan manual pada pengujian yang dilakukan. Model A lebih peka terhadap gerakan kecil tetapi bergantung pada wajah frontal dan tekstur pakaian, sedangkan Model B lebih tahan terhadap kondisi pakaian dan pose tetapi lebih rentan terhadap jitter landmark. Karena kedua model memakai pengolahan sinyal yang sama, akurasi keduanya sangat bergantung pada kondisi pengguna yang diam, cahaya yang cukup, dan waktu pengukuran yang cukup lama.


## *Note

Kode aplikasi web di folder ini ditulis oleh Claude (asisten AI dari Anthropic). Mahasiswa hanya merancang pipeline dari model-model yang digunakan (Model A, Model B, dan pengolahan sinyal).
