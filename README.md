# TRCM - Warehouse Truck Flow

Aplikasi web untuk mengelola alur truk gudang dengan ticket barcode. Data disimpan di **Google Sheets**, backend memakai **Google Apps Script**.

## Alur proses

| Step | Role | Aksi | Status ticket |
|------|------|------|---------------|
| 1 | Admin | Buat appointment di Admin Plan | Total Plan Daily |
| 2 | Security | Create Ticket dari list plan. Jika truk tidak ada di plan, buat ticket manual (isiannya sama dengan form Admin, termasuk Customer) | Waiting Bongkar |
| 3 | Checker | Scan barcode = Start Loading | Sedang Bongkar |
| 4 | Checker | Scan barcode = Finish Loading | Selesai Bongkar |
| 5 | Security | Scan barcode = Truck Out | Truck Keluar |

Alur dikunci di server: status tidak bisa dilompati, dan tiap langkah hanya bisa dilakukan role yang berhak.

## File

| File | Fungsi |
|------|--------|
| `Code.gs` | Backend Apps Script (validasi, lock, tulis ke Sheets) |
| `index.html` | Tampilan aplikasi. Bisa dipakai juga sebagai demo lokal tanpa backend |
| `gudang.html` | Tab **Gudang Live**: peta isometrik gudang (12 dock depan + 10 dock belakang) yang bergerak mengikuti status ticket |
| `README.md` | Panduan ini |

---

## Setup Google Sheets + Apps Script (sekitar 10 menit)

### 1. Buat Google Sheet
1. Buka [sheets.new](https://sheets.new).
2. Beri nama file, misalnya **TRCM Warehouse**.

### 2. Buka Apps Script dari dalam Sheet
Menu **Extensions → Apps Script**. Penting: buka lewat menu ini supaya script otomatis terhubung ke Sheet tadi.

### 3. Pasang backend (`Code.gs`)
1. Di editor, klik file **Code.gs** yang sudah ada.
2. Hapus isinya, lalu paste seluruh isi `Code.gs` dari repo ini.

### 4. Pasang tampilan (`index.html`)
1. Klik tombol **+** di samping "Files" → **HTML**.
2. Namanya harus tepat **`index`** (editor menambah `.html` sendiri).
3. Hapus isi bawaan, lalu paste seluruh isi `index.html`.
4. Tekan **Ctrl+S** (simpan).

### 4b. Pasang tampilan Gudang Live (`gudang.html`)
1. Klik **+** di samping "Files" → **HTML** lagi.
2. Namanya harus tepat **`gudang`**.
3. Paste seluruh isi `gudang.html`, lalu **Ctrl+S**.

Tanpa file ini aplikasi tetap jalan, hanya tab Gudang yang menampilkan pesan gagal dimuat.

### 5. Siapkan sheet otomatis
1. Pilih fungsi **`setup`** pada dropdown di atas editor, lalu klik **Run**.
2. Pertama kali akan muncul izin akses: **Review permissions** → pilih akun Google → **Advanced** → **Go to (nama project) (unsafe)** → **Allow**. Ini normal untuk script buatanmu sendiri.
3. Kembali ke Sheet. Tiga sheet sudah dibuat: `Admin_Plan`, `Tickets`, `Scan_Log`.
4. Opsional, untuk uji coba: jalankan fungsi **`seedDemo`** (isi 3 plan contoh).

Setelah ini, di Sheet akan ada menu **TRCM** (Siapkan sheet, Isi data contoh). Muncul setelah Sheet dibuka ulang.

### 6. Deploy sebagai Web App
1. Klik **Deploy → New deployment**.
2. Klik ikon roda gigi → **Web app**.
3. Isi:
   - Description: `TRCM v1`
   - Execute as: **Me**
   - Who has access: **Anyone** (atau **Anyone within <domain>** bila perusahaan memakai Google Workspace, lebih aman)
4. Klik **Deploy**, lalu salin **Web app URL** (berakhiran `/exec`).
5. Buka URL itu di HP/komputer. Bagikan URL yang sama ke Admin, Security, dan Checker.

### 7. Setiap kali kode diubah
Simpan, lalu **Deploy → Manage deployments → ikon pensil → Version: New version → Deploy**. URL tetap sama. Tanpa langkah ini, perubahan tidak muncul di URL `/exec`.

---

## Cari status ticket

Kotak cari di **Create ticket** (Security) juga menampilkan truk yang sudah punya ticket beserta statusnya.

Di tab **Monitor** ada kotak cari: no plat, No PO/DO, kode ticket, customer, driver, atau origin. Hasil menampilkan status (termasuk yang sudah Selesai Bongkar dan Truck Keluar), ketuk untuk detail. Data 2 hari terakhir langsung tampil; riwayat lama dicari di server setelah 3 huruf (maksimal 50 terbaru).

---

## Gudang Live

Tab **Gudang** (semua role) menampilkan gudang isometrik yang digerakkan data ticket sungguhan:

| Status ticket | Di peta |
|---|---|
| Waiting Bongkar | Truk antre di gerbang (maks. 5 slot terlihat, sisanya masuk antrean tak terlihat) |
| Sedang Bongkar | Truk merapat ke dock, forklift bekerja, progres dihitung dari jam Start (acuan 45 menit) |
| Selesai Bongkar | Truk tetap di dock, tanda selesai |
| Truck Keluar | Truk jalan keluar gerbang lalu hilang dari peta |

**Penanda keterlambatan**: truk yang melewati batas diberi cincin dan label menit di peta (kuning = perhatian, merah = terlambat). Tab **Tindakan** (default) mengurutkan truk bermasalah beserta saran langkahnya, perkiraan waktu tunggu antrean, dan jadwal plan vs kedatangan. Setiap dock punya tanda: cincin putus-putus hijau (kosong), cincin progres + sisa menit (bongkar), cincin berdenyut + "Out" (selesai, siap keluar).

| Tahap | Kuning | Merah |
|---|---|---|
| Antre (Waiting Bongkar) | 30 mnt | 60 mnt |
| Bongkar (Sedang Bongkar) | 45 mnt | 60 mnt |
| Selesai belum keluar | 10 mnt | 20 mnt |

Ubah angkanya di konstanta `LIM` pada `gudang.html` (menit, `[kuning, merah]`). Di HP, peta tampil penuh dan panel menjadi lembar yang ditarik dari bawah (ketuk atau geser pegangan di atasnya).

**Tampilan**: tab Gudang mengisi satu layar. Di desktop peta ada di kiri dan panel (Truk, Dock, Forklift, Aktivitas) di kanan; di HP peta di atas dan panel di bawahnya. Detail ticket muncul setelah truk dipilih. Tombol layar penuh ada di pojok kanan atas peta (tutup dengan tombol yang sama atau Esc), dan peta bisa dicubit untuk zoom.

Dock dipilih Checker saat **Start Loading** (pilihan "Otomatis" mengambil dock kosong pertama) dan disimpan di kolom `Dock` sheet `Tickets`. Dock 1-12 = D1-D12 (depan), 13-22 = B1-B10 (belakang). Dock baru kosong setelah Truck Out. Data diperbarui otomatis tiap polling; sheet lama tanpa kolom `Dock` tetap bekerja (kolom ditambah otomatis saat scan pertama).

## Sumber Admin Plan (ALL OPS)

Daftar plan dibaca langsung dari sheet `Admin_Plan` di spreadsheet ALL OPS (ID ada di konstanta `SOURCE_PLAN` pada `Code.gs`). Aplikasi **hanya membaca**, tidak pernah menulis ke sana.

| Di aplikasi | Kolom ALL OPS |
|---|---|
| No plat | R `Nopol Planned` (akhiran `-RIT1` / `-R1` dibuang) |
| Customer | D `Klien` |
| No PO/DO | H `Doc Number` |
| Jenis transaksi | C `Aktivitas` |
| Jenis truck | Q `Tipe Truk` |
| Tanggal | F `ETA/ETD` |
| Jam | T `Windows Time` (jam mulai) |
| Status | W `Status Eksekusi` (`Finished` dan `Cancelled` tidak ditawarkan ke Security) |

Admin Plan tidak memakai driver; Security mengisinya saat membuat ticket. Koreksi Security pada plan ALL OPS tersimpan di ticket dan `Scan_Log` saja. Plan yang dibuat lewat tombol **Tambah plan** tetap tersimpan di sheet aplikasi.

### Salinan otomatis ke TRCM Warehouse

Jalankan fungsi `aktifkanSalinOtomatis` sekali. Seluruh isi `Admin_Plan` ALL OPS disalin ke sheet `Admin_Plan_OPS`: langsung saat diedit orang, dan paling lambat sekitar 1 menit untuk perubahan lain. Jangan mengedit sheet salinan karena akan tertimpa.

Jenis truck dan Customer dipilih dari dropdown (daftar diambil dari plan dan ticket; pilih **+ Customer lain…** untuk mengetik nama baru). Origin diambil dari kolom Origin (I) ALL OPS dan boleh dikoreksi Security. Kolom `Origin` ditambahkan otomatis di akhir sheet `Admin_Plan` dan `Tickets` saat Code.gs terbaru pertama kali jalan.

Bila plan belum punya plat, Security mengisinya saat membuat ticket. Bila belum punya No PO/DO, boleh dikosongkan.

Setelah memasang `Code.gs`, jalankan fungsi `tesAdminPlan` sekali dari editor untuk memberi izin baca, lalu deploy versi baru.

## Cara pakai di lapangan

**Admin**: tab Plan → pilih tanggal → **Tambah plan** (tanggal, jam, no plat, customer, No PO/DO, jenis transaksi, jenis truck).

Tombol **Hapus** di tiap baris plan muncul selama truk belum mulai bongkar. Bila plan sudah punya ticket (status Waiting Bongkar), ticket-nya ikut dibatalkan (status `Dibatalkan`, baris tetap tersimpan di sheet sebagai arsip, nomor ticket tidak dipakai ulang). Setelah Start Loading, plan tidak bisa dihapus.

**Security**
1. Tab **Ticket** → pilih truk dari daftar plan → **Buat** → cek data (Security boleh mengubah **No plat**, **Driver**, **Jenis transaksi**, **No PO/DO**; perubahan ikut tersimpan di plan dan tercatat di `Scan_Log`) → **Buat ticket**. Gate pass dengan barcode muncul, tekan **Cetak** (format 80 mm) atau tunjukkan layarnya ke driver.
2. Truk tidak ada di daftar? Tekan **Truk tidak ada di plan? Buat ticket manual** (form sama dengan Tambah plan Admin). Jika plat ternyata ada di plan hari ini, aplikasi menawarkan "Buat dari plan".
3. Saat truk keluar: tab **Truck Out** → scan barcode.

**Checker**: tab **Scan** → pilih **Start Loading** atau **Finish Loading** → scan barcode.

**Monitor** (semua role): papan 4 kolom status, lama tiap truk di statusnya, rata-rata waktu tunggu dan bongkar. Ketuk kartu untuk melihat detail dan mencetak ulang ticket. Data diperbarui otomatis tiap 15 detik.

### Cara scan
- **Scanner barcode USB/Bluetooth** (paling cepat): kursor sudah ada di kolom kode, scan, selesai (scanner mengirim Enter otomatis).
- **Kamera HP**: tombol kamera di samping kolom kode.
- **Manual**: ketik Ticket ID atau no plat, tekan tombol proses.

---

## Opsi: PIN per role

Di `Code.gs` bagian atas:

```js
const ROLE_PINS = { admin: '1111', security: '2222', checker: '3333' };
```

Kosong (`''`) berarti tanpa PIN. Ini pengaman ringan agar role tidak tertukar, bukan pengganti pembatasan akses Google (gunakan "Anyone within domain" bila memungkinkan). Setelah mengubah, deploy ulang (langkah 7).

## Opsi: kamera tidak jalan di URL Apps Script

Web App Apps Script tampil di dalam iframe, dan sebagian browser/HP memblokir kamera di sana. Bila itu terjadi, host `index.html` di GitHub Pages (kamera berjalan normal di HTTPS biasa) dan arahkan ke backend:

1. Di `index.html` cari baris `const API_URL = '';` lalu isi dengan URL Web App `/exec`:
   ```js
   const API_URL = 'https://script.google.com/macros/s/XXXXXXXX/exec';
   ```
2. Push ke repo, aktifkan **Settings → Pages → Deploy from branch → main / root**.
3. Buka `https://iqbalmantam.github.io/truck-flow/`.

Mode ini memakai `doPost` di `Code.gs` (sudah tersedia). Web App harus di-deploy dengan akses **Anyone**.

## Demo lokal (tanpa Google)

Saat `API_URL` sudah terisi, tambahkan `?demo=1` di akhir alamat (misalnya `index.html?demo=1`) untuk mencoba aplikasi dengan data contoh tanpa menyentuh Google Sheets asli.

`API_URL` di repo ini sudah terisi dan tersambung ke data asli. Untuk demo, kosongkan dulu (`const API_URL = '';`), lalu buka `index.html` di browser. Aplikasi masuk **mode demo**: data tersimpan di browser (localStorage) dan tidak hilang saat refresh, ada tombol "Reset data demo".

---

## Yang diperbaiki dari versi sebelumnya

**Bug**
- **Data dashboard bisa kosong**: Sheets mengubah teks tanggal/jam menjadi objek `Date`, yang tidak bisa dikirim ke browser oleh `google.script.run`. Kolom kini berformat teks dan nilai dinormalkan di server.
- **Ticket ID dan nomor plan bisa ganda**: ID dibuat dari jumlah baris (rusak jika ada baris dihapus, dan dua orang menekan bersamaan). Kini dihitung dari nomor terbesar dan dikunci dengan `LockService`.
- **Truk tidak bisa datang lagi**: dulu satu no plat hanya bisa punya satu ticket seumur hidup. Kini hanya diblokir bila ticket sebelumnya belum `Truck Keluar`.
- **Ticket dari plan**: pengecekan duplikat kini per plan dan status plan menjadi `Ticketed`, sehingga plan yang sama tidak bisa dibuatkan ticket dua kali.
- **Role tidak diperiksa di server**: siapa pun bisa memanggil aksi role lain. Kini setiap aksi dicek role (dan PIN bila diisi).
- **Alur status**: status tak dikenal lolos validasi. Kini setiap langkah wajib dari status yang tepat.
- **Log scan**: kolom `Scanner_By` sama dengan `Role`. Kini berisi nama petugas.
- **Demo**: `id` tombol kamera ganda (Finish Loading tidak bisa menghentikan kamera), `ring` CSS tidak valid, `showToast(err)` menampilkan objek, data hilang saat refresh, rentan XSS lewat `innerHTML`.

**Performa**
- Server hanya membaca 800 baris terakhir per sheet dan hanya mengirim data N hari terakhir plus ticket yang masih aktif.
- Tailwind CDN dan Font Awesome diganti CSS sendiri dan ikon SVG inline (lebih ringan dan tidak bergantung CDN untuk tampilan).
- Barcode Code 128 di gate pass dibuat langsung di aplikasi (tanpa library luar), jadi tetap tampil walau CDN diblokir. Hanya kamera scan yang masih memuat library html5-qrcode dari CDN.
- Library kamera dan barcode dimuat saat dibutuhkan.
- Polling 15 detik berhenti saat tab tidak terlihat.

**Fitur baru**
- Monitor papan status, rata-rata waktu tunggu dan bongkar, batalkan plan, cari plan, cetak ulang ticket, gate pass siap cetak 80 mm, bunyi dan getar saat scan, kolom `Start_At`, `Finish_At`, `Out_At` di sheet `Tickets`.

## Catatan data

- Admin Plan dan Tickets punya 3 kolom baru di ujung kanan: `Jenis_Transaksi`, `Jenis_Truck`, `No_PoDo`. Sheet lama dilengkapi otomatis (kolom ditambah tanpa menghapus data). Dock memakai 17 slot (12 depan, 5 belakang), sama dengan peta Gudang.
- Dashboard di-cache server 5 detik agar banyak perangkat yang polling tidak membebani Sheet; cache dibuang otomatis setiap ada perubahan data.

- Kolom `Customer` ada di ujung kanan `Admin_Plan` dan `Tickets`, ditambahkan otomatis. Setelah memperbarui `Code.gs`, deploy versi baru.
- Edit data langsung di Sheet boleh, tetapi jangan mengubah urutan kolom dan jangan menghapus baris header.
- Setelah berbulan-bulan, pindahkan baris lama ke sheet arsip (potong baris di atas, biarkan header). Aplikasi tetap cepat karena hanya membaca baris terbaru.
- Sheet `Tickets` yang sudah ada (12 kolom) otomatis dilengkapi 3 kolom baru saat aplikasi dibuka.
