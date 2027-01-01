/**
 * ============================================================
 *  TRCM - Warehouse Truck Flow  |  Backend Google Apps Script
 *  Sumber data: Google Sheets (Admin_Plan, Tickets, Scan_Log)
 *
 *  Alur:
 *   1 Admin     -> buat Appointment (Admin_Plan)
 *   2 Security  -> Create Ticket dari plan, atau manual bila tidak ada di plan
 *                  status: Waiting Bongkar
 *   3 Checker   -> scan barcode = Start Loading   -> Sedang Bongkar
 *   4 Checker   -> scan barcode = Finish Loading  -> Selesai Bongkar
 *   5 Security  -> scan barcode = Truck Out       -> Truck Keluar
 *
 *  Cara pakai: lihat README.md (Setup 10 menit).
 * ============================================================
 */

// ------------------------------------------------------------
// KONFIGURASI  (ubah di sini bila perlu)
// ------------------------------------------------------------
const TZ = 'Asia/Jakarta';

// PIN per role. Kosongkan ('') bila tidak ingin memakai PIN.
// Ini pengaman ringan agar role tidak salah pakai, bukan pengganti login Google.
const ROLE_PINS = { admin: '', security: '', checker: '', management: '' };

// Password Management TIDAK ditulis di sini (kode ini ada di GitHub). Atur lewat menu Sheet:
// TRCM > Atur password Management. Selama belum diatur, role Management tidak bisa dipakai.
const MGMT_KEY = 'MGMT_PASSWORD';
const MGMT_MAX_GAGAL = 10;   // setelah 10 kali salah, login Management ditahan 10 menit

// Dashboard hanya memuat data N hari ke belakang (+ semua yang masih aktif)
// supaya aplikasi tetap cepat walau Sheet sudah berisi ribuan baris.
const DAYS_BACK = 2;

// Jumlah baris terakhir yang dibaca per sheet (jaga performa)
const MAX_ROWS_READ = 800;

// Sumber Admin Plan: spreadsheet ALL OPS. HANYA DIBACA, aplikasi tidak pernah menulis ke sana.
const SOURCE_PLAN = { id: '1sbUBbtZxS1wZRC0Mlzp_zJBVNjrykNY6FqW1kbBC7ls', sheet: 'Admin_Plan' };
// Nomor kolom sumber (0-based): C=Aktivitas, D=Klien, F=ETA/ETD, H=Doc Number, Q=Tipe Truk, R=Nopol Planned, T=Windows Time, W=Status Eksekusi
const SRC = { TRX: 2, CUST: 3, DATE: 5, PODO: 7, ORIGIN: 8, TRUCK: 16, PLAT: 17, TIME: 19, STATUS: 22 };

const SHEETS = { PLAN: 'Admin_Plan', TICKET: 'Tickets', LOG: 'Scan_Log', LIBUR: 'Hari_Libur', KOMENTAR: 'Komentar' };

const ST = {
  WAIT: 'Waiting Bongkar',
  LOADING: 'Sedang Bongkar',
  DONE: 'Selesai Bongkar',
  OUT: 'Truck Keluar',
  VOID: 'Dibatalkan'   // ticket dibatalkan (baris disimpan sebagai arsip)
};

const HEADERS = {
  Admin_Plan: ['No', 'Tanggal', 'Waktu', 'No_Plat', 'Driver', 'Jenis_Barang', 'Tujuan', 'Status_Plan', 'Created_At', 'Created_By', 'Jenis_Transaksi', 'Jenis_Truck', 'No_PoDo', 'Customer', 'Origin'],
  Tickets: ['Ticket_ID', 'Plan_No', 'Tanggal', 'No_Plat', 'Driver', 'Jenis_Barang', 'Tujuan', 'Status', 'Created_By', 'Created_At', 'Updated_At', 'Notes', 'Start_At', 'Finish_At', 'Out_At', 'Dock', 'Jenis_Transaksi', 'Jenis_Truck', 'No_PoDo', 'Customer', 'Origin'],
  Scan_Log: ['Timestamp', 'Ticket_ID', 'No_Plat', 'Role', 'Status_Baru', 'Scanner_By', 'Keterangan'],
  Hari_Libur: ['Tanggal', 'Keterangan'],  // tanggal merah; di menu Summary dihitung seperti hari Minggu
  Komentar: ['Timestamp', 'Ticket_ID', 'No_Plat', 'Nama', 'Komentar', 'Status_Saat_Itu']
};

// Indeks kolom (0-based) agar tidak ada "angka ajaib" tersebar di kode
const P = { NO: 0, DATE: 1, TIME: 2, PLAT: 3, DRIVER: 4, GOODS: 5, DEST: 6, STATUS: 7, CREATED: 8, BY: 9, TRX: 10, TRUCK: 11, PODO: 12, CUST: 13, ORIGIN: 14 };
const T = { ID: 0, PLAN: 1, DATE: 2, PLAT: 3, DRIVER: 4, GOODS: 5, DEST: 6, STATUS: 7, BY: 8, CREATED: 9, UPDATED: 10, NOTES: 11, START: 12, FINISH: 13, OUT: 14, DOCK: 15, TRX: 16, TRUCK: 17, PODO: 18, CUST: 19, ORIGIN: 20 };

// Dock = pasangan pintu, slot 1..17 (12 depan + 5 belakang). Harus sama dengan DOCK_MAP di index.html / gudang.html.
const DOCK_LABELS = ['1&2', '3&4', '5&6', '7&8', '9&10', '11&12', '13&14', '15&16', '17&18', '19&20', '21&22', '23&24',
                     '15&16', '17&18', '19&20', '21&22', '23&24'];
const DOCK_COUNT = DOCK_LABELS.length;
function dockName_(n) { return (n <= 12 ? 'Depan ' : 'Belakang ') + DOCK_LABELS[n - 1]; }

// Pilihan yang sama dengan form Admin Plan di index.html
const TRX_TYPES = ['Inbound', 'Outbound'];
const TRUCK_TYPES = ['Wingbox', 'Big Mama', '40 Feet Container', '20 Feet Container', 'Losbak', 'Tronton', 'Blind Van', 'CDD', 'CDE', 'Mobil Pribadi', 'Motor', 'Fuso', 'Grand Max'];

// Aksi scan: siapa boleh, dari status apa ke status apa
const SCAN_ACTIONS = {
  start:    { role: 'checker',  from: ST.WAIT,    to: ST.LOADING, col: T.START,  label: 'Start Loading' },
  finish:   { role: 'checker',  from: ST.LOADING, to: ST.DONE,    col: T.FINISH, label: 'Finish Loading' },
  truckout: { role: 'security', from: ST.DONE,    to: ST.OUT,     col: T.OUT,    label: 'Truck Out' }
};

// ------------------------------------------------------------
// WEB APP ENTRY POINTS
// ------------------------------------------------------------
function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('TRCM - Warehouse Truck Flow')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// Dipakai bila frontend di-host di luar Apps Script (mis. GitHub Pages).
// Body: JSON string (dikirim sebagai text/plain agar tanpa preflight CORS).
function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return jsonOut_({ ok: false, error: 'Permintaan tidak valid.' });
  }
  return jsonOut_(apiCall(req));
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Prakiraan BMKG untuk Telajung, Cikarang Barat. Diambil lewat server karena browser tidak bisa mengambilnya langsung.
function getCuaca_() {
  const cache = CacheService.getScriptCache();
  const simpan = cache.get('cuaca');
  if (simpan) return JSON.parse(simpan);
  const props = PropertiesService.getScriptProperties();
  const lama = props.getProperty('cuaca');                    // data terakhir yang berhasil diambil
  let sebab = cache.get('cuacaGagal');                        // baru saja gagal: jangan langsung minta lagi
  if (!sebab) {
    const res = UrlFetchApp.fetch('https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=32.16.08.2010', { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) {
      const list = [].concat.apply([], JSON.parse(res.getContentText()).data[0].cuaca)
        .map(c => ({ utc_datetime: c.utc_datetime, weather: c.weather, weather_desc: c.weather_desc }));
      const teks = JSON.stringify(list);
      cache.put('cuaca', teks, 3600);                         // 1 jam
      props.setProperty('cuaca', teks);
      return list;
    }
    sebab = 'BMKG HTTP ' + res.getResponseCode();             // 429 = terlalu banyak permintaan
    cache.put('cuacaGagal', sebab, 600);                      // coba lagi setelah 10 menit
  }
  if (lama) return JSON.parse(lama);                          // prakiraan mencakup beberapa hari, masih bisa dipakai
  throw new UserError(sebab);
}

// Jalankan sekali dari editor Apps Script untuk memberi izin akses internet, lalu cek lognya.
function tesCuaca() {
  Logger.log(getCuaca_().slice(0, 3));
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('TRCM')
      .addItem('Siapkan sheet (setup)', 'setup')
      .addItem('Aktifkan salin otomatis Admin_Plan ALL OPS', 'aktifkanSalinOtomatis')
      .addItem('Isi data contoh', 'seedDemo')
      .addItem('Atur password Management', 'aturPasswordManagement')
      .addToUi();
  } catch (e) { /* bukan container-bound, abaikan */ }
}

// ------------------------------------------------------------
// API UTAMA  (dipanggil lewat google.script.run.apiCall atau doPost)
// Selalu mengembalikan {ok:true,data} atau {ok:false,error}
// ------------------------------------------------------------
class UserError extends Error {}

function apiCall(req) {
  try {
    req = req || {};
    const action = String(req.action || '');
    const payload = req.payload || {};

    if (action === 'config') return { ok: true, data: getConfig_() };

    // Halaman Gudang Live (file HTML 'gudang'); tanpa data sensitif, data dikirim dari aplikasi utama
    if (action === 'gudangHtml') return { ok: true, data: HtmlService.createHtmlOutputFromFile('gudang').getContent() };

    // Prakiraan cuaca untuk Gudang Live (data publik BMKG, tanpa login)
    if (action === 'cuaca') return { ok: true, data: getCuaca_() };

    if (action === 'login') {
      auth_(req);
      return { ok: true, data: { role: req.role } };
    }

    if (action === 'dashboard') {
      auth_(req);
      return { ok: true, data: dashboardCached_() };
    }

    // Ringan: ticket saja (tanpa Admin Plan / ALL OPS), supaya daftar scan cepat tampil
    if (action === 'tickets') {
      auth_(req);
      return { ok: true, data: { tickets: tickets_(), today: todayStr_(), serverNow: nowStr_() } };
    }

    // Siapa yang membuat / scan sebuah ticket (dari Scan_Log), dipanggil saat Detail ticket dibuka
    if (action === 'ticketLog') {
      auth_(req);
      return { ok: true, data: ticketLog_(payload.ticketId) };
    }

    // Menu Summary: data mentah ringkas untuk rentang tanggal; hitungannya dilakukan di aplikasi
    if (action === 'summary') {
      auth_(req, ['management']);
      return { ok: true, data: summaryData_(payload.from, payload.to) };
    }

    // Menu Komentar: riwayat komentar Management; Checker dan Security hanya membaca
    if (action === 'comments') {
      auth_(req, ['management', 'checker', 'security']);
      return { ok: true, data: komentarData_(payload.from, payload.to) };
    }

    // Cari ticket di seluruh riwayat (dashboard hanya membawa beberapa hari terakhir)
    if (action === 'search') {
      auth_(req);
      return { ok: true, data: searchTickets_(payload.q) };
    }

    const writers = {
      addPlan:            { roles: ['admin'],    fn: addPlan_ },
      cancelPlan:         { roles: ['admin'],    fn: cancelPlan_ },
      deletePlan:         { roles: ['admin'],    fn: deletePlan_ },
      ticketFromPlan:     { roles: ['security'], fn: ticketFromPlan_ },
      ticketManual:       { roles: ['security'], fn: ticketManual_ },
      scan:               { roles: ['checker', 'security'], fn: scan_ },
      correct:            { roles: ['admin', 'checker', 'security'], fn: correct_ },
      comment:            { roles: ['management'], fn: comment_ }
    };
    const w = writers[action];
    if (!w) throw new UserError('Aksi tidak dikenal: ' + action);
    auth_(req, w.roles);

    // Kunci agar dua orang yang menekan tombol bersamaan tidak membuat ID ganda
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new UserError('Server sedang sibuk, coba lagi sebentar.');
    try {
      return { ok: true, data: w.fn(payload, req) };
    } finally {
      try {
        SpreadsheetApp.flush();   // tulisan harus sudah tersimpan sebelum giliran berikutnya membaca
      } finally {
        try { CacheService.getScriptCache().remove(DASH_KEY); } catch (e) { /* abaikan */ }
        lock.releaseLock();
      }
    }
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err && err.stack ? err.stack : err);
    return { ok: false, error: err.message || String(err) };
  }
}

function getConfig_() {
  return {
    app: 'TRCM',
    tz: TZ,
    pinRequired: {
      admin: !!ROLE_PINS.admin,
      security: !!ROLE_PINS.security,
      checker: !!ROLE_PINS.checker,
      management: true
    }
  };
}

function auth_(req, allowedRoles) {
  const role = String(req.role || '');
  if (!ROLE_PINS.hasOwnProperty(role)) throw new UserError('Role tidak dikenal.');
  if (role === 'management') {
    cekPasswordManagement_(req.pin);
  } else {
    const pin = ROLE_PINS[role];
    if (pin && String(req.pin || '') !== String(pin)) throw new UserError('PIN salah.');
  }
  if (allowedRoles && allowedRoles.indexOf(role) === -1) {
    throw new UserError('Role ' + role + ' tidak berhak melakukan aksi ini.');
  }
}

function cekPasswordManagement_(diketik) {
  const benar = PropertiesService.getScriptProperties().getProperty(MGMT_KEY);
  if (!benar) throw new UserError('Password Management belum diatur. Buka Sheet TRCM, menu TRCM > Atur password Management.');
  const cache = CacheService.getScriptCache(), gagal = Number(cache.get('mgmtGagal')) || 0;
  if (gagal >= MGMT_MAX_GAGAL) throw new UserError('Terlalu banyak password salah. Coba lagi 10 menit lagi.');
  if (String(diketik || '') !== benar) {
    cache.put('mgmtGagal', String(gagal + 1), 600);
    throw new UserError('Password salah.');
  }
}

// Dijalankan dari menu Sheet: TRCM > Atur password Management
function aturPasswordManagement() {
  const ui = SpreadsheetApp.getUi();
  const jawab = ui.prompt('Password Management', 'Ketik password baru (4 angka):', ui.ButtonSet.OK_CANCEL);
  if (jawab.getSelectedButton() !== ui.Button.OK) return;
  const baru = jawab.getResponseText().trim();
  if (!/^\d{4}$/.test(baru)) { ui.alert('Password harus 4 angka. Tidak ada yang diubah.'); return; }
  PropertiesService.getScriptProperties().setProperty(MGMT_KEY, baru);
  CacheService.getScriptCache().remove('mgmtGagal');
  ui.alert('Password Management tersimpan.');
}

// ------------------------------------------------------------
// HELPER: sheet, baca/tulis
// ------------------------------------------------------------
function ss_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new UserError('Script belum terhubung ke Google Sheet. Buka dari Extensions > Apps Script di dalam Sheet.');
  // Pengaman: header sheet aplikasi tidak boleh menimpa Admin_Plan milik ALL OPS
  if (ss.getId() === SOURCE_PLAN.id) throw new UserError('Pasang script ini di Sheet TRCM, bukan di spreadsheet ALL OPS.');
  return ss;
}

// Pastikan sheet + header ada. Aman dipanggil berulang.
const sheetMemo_ = {};   // cache per eksekusi: cek header cukup sekali per sheet
function sheet_(name) {
  if (sheetMemo_[name]) return sheetMemo_[name];
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  const headers = HEADERS[name];
  if (!sh) {
    sh = ss.insertSheet(name);
    formatSheet_(sh, name);
  } else if (sh.getLastColumn() < headers.length || sh.getRange(1, 1).getValue() !== headers[0]) {
    // sheet lama / header kurang -> lengkapi tanpa menghapus data
    formatSheet_(sh, name);
  }
  return (sheetMemo_[name] = sh);
}

function formatSheet_(sh, name) {
  const headers = HEADERS[name];
  // Sheet lama bisa punya lebih sedikit kolom dari skema baru -> tambah dulu agar range tidak di luar grid
  if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, headers.length).setValues([headers])
    .setFontWeight('bold').setBackground('#0e1b33').setFontColor('#ffffff');
  sh.setFrozenRows(1);

  // Kolom teks supaya tanggal/jam/plat TIDAK diubah Sheets menjadi tipe Date/angka.
  // (Ini penyebab klasik data kosong di aplikasi: objek Date tidak bisa dikirim ke browser.)
  const textCols = {
    Admin_Plan: [P.DATE, P.TIME, P.PLAT, P.CREATED, P.PODO, P.CUST, P.ORIGIN],
    Tickets: [T.DATE, T.PLAT, T.CREATED, T.UPDATED, T.START, T.FINISH, T.OUT, T.PODO, T.CUST, T.ORIGIN],
    Scan_Log: [0, 1, 2],
    Hari_Libur: [0],
    Komentar: [0, 1, 2, 3, 4, 5]
  }[name];
  textCols.forEach(function (c) {
    sh.getRange(2, c + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
  });

  if (name === SHEETS.TICKET) {
    const rng = sh.getRange(2, T.STATUS + 1, sh.getMaxRows() - 1, 1);
    const colors = [[ST.WAIT, '#dcfce7'], [ST.LOADING, '#ffedd5'], [ST.DONE, '#ccfbf1'], [ST.OUT, '#ede9fe']];
    sh.setConditionalFormatRules(colors.map(function (c) {
      return SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(c[0]).setBackground(c[1]).setRanges([rng]).build();
    }));
  }
  sh.autoResizeColumns(1, headers.length);
}

// Tickets dibaca seluruhnya (ticket aktif & riwayat tidak boleh terpotong); sheet lain maks MAX_ROWS_READ -> [{row: nomorBarisSheet, v: [...]}]
function readRows_(sh, nCols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const start = sh.getName() === SHEETS.TICKET ? 2 : Math.max(2, last - MAX_ROWS_READ + 1);
  const values = sh.getRange(start, 1, last - start + 1, nCols).getValues();
  return values.map(function (v, i) { return { row: start + i, v: v }; });
}

function nowStr_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'); }
function todayStr_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function daysAgoStr_(n) { return Utilities.formatDate(new Date(Date.now() - n * 86400000), TZ, 'yyyy-MM-dd'); }

// Nilai sel -> teks aman (Date dari Sheets diubah ke teks)
function cellText_(v, kind) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, TZ, kind === 'time' ? 'HH:mm' : (kind === 'datetime' ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd'));
  }
  return v === null || v === undefined ? '' : String(v);
}

// ------------------------------------------------------------
// HELPER: normalisasi & validasi input
// ------------------------------------------------------------
function normPlat_(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

// "b1234abc" -> "B 1234 ABC"
function fmtPlat_(s) {
  const n = normPlat_(s);
  const m = /^([A-Z]{1,2})(\d{1,4})([A-Z]{0,3})$/.exec(n);
  return m ? [m[1], m[2], m[3]].filter(Boolean).join(' ') : n;
}

function clean_(s, max, label, required) {
  let t = String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim();
  t = t.replace(/^[=+\-@]+/, ''); // cegah formula injection di Sheet
  if (t.length > max) t = t.substring(0, max);
  if (required && !t) throw new UserError(label + ' wajib diisi.');
  return t;
}

function checkPlat_(s) {
  const n = normPlat_(s);
  if (!/^[A-Z]{1,2}\d{1,4}[A-Z]{0,3}$/.test(n)) {
    throw new UserError('No plat tidak valid. Contoh: B 1234 ABC');
  }
  return fmtPlat_(n);
}

function oneOf_(s, list, label) {
  const t = String(s || '').trim();
  if (!t) throw new UserError(label + ' wajib dipilih.');
  if (list.indexOf(t) === -1) throw new UserError(label + ' tidak valid.');
  return t;
}

function checkDate_(s) {
  const t = String(s || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t) || isNaN(new Date(t + 'T00:00:00Z').getTime())) throw new UserError('Tanggal tidak valid.');
  return t;
}

function checkTime_(s) {
  const t = String(s || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw new UserError('Waktu tidak valid (format HH:mm).');
  return t;
}

// ------------------------------------------------------------
// MAPPER baris -> objek
// ------------------------------------------------------------
function toPlan_(r) {
  const v = r.v;
  return {
    no: Number(v[P.NO]),
    tanggal: cellText_(v[P.DATE], 'date'),
    waktu: cellText_(v[P.TIME], 'time'),
    noPlat: cellText_(v[P.PLAT]),
    driver: cellText_(v[P.DRIVER]),
    jenisBarang: cellText_(v[P.GOODS]),
    tujuan: cellText_(v[P.DEST]),
    statusPlan: cellText_(v[P.STATUS]) || 'Planned',
    jenisTransaksi: cellText_(v[P.TRX]),
    jenisTruck: cellText_(v[P.TRUCK]),
    noPoDo: cellText_(v[P.PODO]),
    customer: cellText_(v[P.CUST]),
    origin: cellText_(v[P.ORIGIN])
  };
}

function toTicket_(r) {
  const v = r.v;
  return {
    ticketId: cellText_(v[T.ID]),
    // angka = plan buatan aplikasi, teks = kunci plan ALL OPS (lihat setPlanKey_)
    planNo: v[T.PLAN] === '' ? '' : (isNaN(Number(v[T.PLAN])) ? String(v[T.PLAN]) : Number(v[T.PLAN])),
    tanggal: cellText_(v[T.DATE], 'date'),
    noPlat: cellText_(v[T.PLAT]),
    driver: cellText_(v[T.DRIVER]),
    jenisBarang: cellText_(v[T.GOODS]),
    tujuan: cellText_(v[T.DEST]),
    status: cellText_(v[T.STATUS]),
    createdBy: cellText_(v[T.BY]),
    createdAt: cellText_(v[T.CREATED], 'datetime'),
    updatedAt: cellText_(v[T.UPDATED], 'datetime'),
    notes: cellText_(v[T.NOTES]),
    startAt: cellText_(v[T.START], 'datetime'),
    finishAt: cellText_(v[T.FINISH], 'datetime'),
    outAt: cellText_(v[T.OUT], 'datetime'),
    dock: Number(v[T.DOCK]) > 0 ? Number(v[T.DOCK]) : 0,
    jenisTransaksi: cellText_(v[T.TRX]),
    jenisTruck: cellText_(v[T.TRUCK]),
    noPoDo: cellText_(v[T.PODO]),
    customer: cellText_(v[T.CUST]),
    origin: cellText_(v[T.ORIGIN])
  };
}

// ------------------------------------------------------------
// SUMBER: Admin Plan dari ALL OPS (baca saja)
// ------------------------------------------------------------
// "B9082UEW-RIT 1" -> "B 9082 UEW". Isi yang bukan plat (mis. CANCEL) ditampilkan apa adanya.
function srcPlat_(s) {
  const raw = String(s || '').trim().toUpperCase();
  const base = raw.replace(/(?:[-\s]*RIT\s*\d*|[-\s]+R\d+)$/, '').replace(/-\d+$/, '');
  return /^[A-Z]{1,2}\d{1,4}[A-Z]{0,3}$/.test(normPlat_(base)) ? fmtPlat_(base) : raw;
}

// "21-Dec-26" atau Date -> "2026-12-21"
function srcDate_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(String(v).trim());
  const bulan = m ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[2].toLowerCase()) / 3 + 1 : 0;
  if (!m || bulan < 1 || bulan !== Math.floor(bulan)) return '';
  return (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + ('0' + bulan).slice(-2) + '-' + ('0' + m[1]).slice(-2);
}

function toSourcePlan_(v, tz) {
  const text = function (i) { return String(v[i] === null || v[i] === undefined ? '' : v[i]).trim(); };
  const status = text(SRC.STATUS).toLowerCase();
  const trx = text(SRC.TRX).toLowerCase();
  const jam = /(\d{1,2})[:.](\d{2})/.exec(text(SRC.TIME));   // "Pagi (08:30 s/d 12:00)" -> 08:30
  return {
    no: '',   // diisi sourcePlans_()
    ext: true,
    tanggal: srcDate_(v[SRC.DATE], tz),
    waktu: jam ? ('0' + jam[1]).slice(-2) + ':' + jam[2] : '',
    noPlat: srcPlat_(v[SRC.PLAT]),
    driver: '',
    jenisBarang: '',
    tujuan: '',
    statusPlan: status === 'cancelled' || text(SRC.PLAT).toUpperCase() === 'CANCEL' ? 'Cancelled' : (status === 'finished' ? 'Finished' : 'Planned'),
    jenisTransaksi: TRX_TYPES.filter(function (t) { return t.toLowerCase() === trx; })[0] || text(SRC.TRX),
    jenisTruck: text(SRC.TRUCK),
    noPoDo: text(SRC.PODO),
    customer: text(SRC.CUST),
    origin: text(SRC.ORIGIN)
  };
}

function sourcePlans_() {
  let ss, sh;
  try {
    ss = SpreadsheetApp.openById(SOURCE_PLAN.id);
    sh = ss.getSheetByName(SOURCE_PLAN.sheet);
  } catch (e) {
    console.error(e);
    throw new UserError('Sheet ALL OPS tidak bisa dibuka. Jalankan fungsi tesAdminPlan di editor Apps Script untuk memberi izin, dan pastikan akun pemilik script punya akses.');
  }
  if (!sh) throw new UserError('Sheet ' + SOURCE_PLAN.sheet + ' tidak ditemukan di ALL OPS.');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = ss.getSpreadsheetTimeZone();
  // Baca kolom tanggal saja dulu, lalu hanya blok baris yang tanggalnya masuk jendela dashboard (bukan semua ±2.800 baris).
  // Nomor urut kunci plan dihitung per tanggal, jadi kunci tidak berubah.
  const from = daysAgoStr_(DAYS_BACK);
  const dates = sh.getRange(2, SRC.DATE + 1, last - 1, 1).getValues();
  let lo = 0, hi = -1;
  dates.forEach(function (r, i) {
    const d = srcDate_(r[0], tz);
    if (d && d >= from) { if (hi < 0) lo = i; hi = i; }
  });
  if (hi < 0) return [];
  return sh.getRange(2 + lo, 1, hi - lo + 1, SRC.STATUS + 1).getValues()
    .map(function (v) { return toSourcePlan_(v, tz); })
    .filter(function (p) { return p.tanggal && p.customer; })
    .map(setPlanKey_({}));
}

// Kunci plan dari isinya. ID di kolom A ALL OPS mengikuti nomor baris, jadi berubah bila baris
// disisipkan / dihapus / diurutkan. Nopol tidak dipakai karena bisa baru diisi belakangan.
// Baris kembar (satu DO, beberapa RIT) dibedakan dengan urutan kemunculan.
function setPlanKey_(seen) {
  const next = function (base) { seen[base] = (seen[base] || 0) + 1; return base + '#' + seen[base]; };
  return function (p) {
    const head = ['OPS', p.customer, p.tanggal].join('|') + '|';
    // alt = kunci saat No PO masih kosong; nomor urutnya dihitung dari semua baris supaya tetap sama setelah PO diisi
    p.alt = next(head + p.jenisTransaksi + ' ' + p.jenisTruck);
    p.no = p.noPoDo ? next(head + p.noPoDo) : p.alt;
    return p;
  };
}

// Jalankan sekali dari editor untuk memberi izin baca ALL OPS dan mengecek hasilnya
function tesAdminPlan() {
  const today = todayStr_();
  const all = sourcePlans_();
  const hari = all.filter(function (p) { return p.tanggal === today; });
  console.log('Total plan: ' + all.length + ', hari ini: ' + hari.length);
  console.log(JSON.stringify(hari.slice(0, 3), null, 2));
}

// ------------------------------------------------------------
// SALINAN Admin_Plan ALL OPS -> sheet Admin_Plan_OPS (satu arah)
// Sheet Admin_Plan milik aplikasi tidak disentuh (susunan kolomnya berbeda).
// ------------------------------------------------------------
const MIRROR_SHEET = 'Admin_Plan_OPS';

// Jalankan sekali dari editor / menu TRCM
function aktifkanSalinOtomatis() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'salinAdminPlan') ScriptApp.deleteTrigger(t);
  });
  PropertiesService.getScriptProperties().deleteProperty('salin.stamp');
  PropertiesService.getScriptProperties().deleteProperty('salin.hash');
  ScriptApp.newTrigger('salinAdminPlan').timeBased().everyMinutes(1).create();   // cadangan, termasuk perubahan oleh script lain
  try {
    ScriptApp.newTrigger('salinAdminPlan').forSpreadsheet(SOURCE_PLAN.id).onChange().create();   // langsung saat diedit orang
  } catch (e) {
    console.warn('Trigger saat-diedit tidak bisa dibuat, salinan berjalan tiap 1 menit. ' + e);
  }
  salinAdminPlan();
}

function salinAdminPlan() {
  const lock = LockService.getDocumentLock();   // terpisah dari lock scan, supaya scan tidak menunggu
  if (!lock.tryLock(20000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const dest = ss_();
    let out = dest.getSheetByName(MIRROR_SHEET);
    // Lewati bila file ALL OPS belum berubah sejak salinan terakhir (hemat kuota trigger)
    const stamp = String(DriveApp.getFileById(SOURCE_PLAN.id).getLastUpdated().getTime());
    if (out && props.getProperty('salin.stamp') === stamp) return;

    const src = SpreadsheetApp.openById(SOURCE_PLAN.id).getSheetByName(SOURCE_PLAN.sheet);
    if (!src) throw new Error('Sheet ' + SOURCE_PLAN.sheet + ' tidak ditemukan di ALL OPS.');
    const values = src.getDataRange().getDisplayValues();   // teks persis seperti tampil di ALL OPS
    const hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(values), Utilities.Charset.UTF_8));
    if (!out || props.getProperty('salin.hash') !== hash) {
      if (!out) out = dest.insertSheet(MIRROR_SHEET);
      const rows = values.length, cols = values[0].length;
      if (out.getMaxRows() < rows) out.insertRowsAfter(out.getMaxRows(), rows - out.getMaxRows());
      if (out.getMaxColumns() < cols) out.insertColumnsAfter(out.getMaxColumns(), cols - out.getMaxColumns());
      out.getRange(1, 1, rows, cols).setNumberFormat('@').setValues(values);
      // Buang sisa baris / kolom bila sumber mengecil
      if (out.getMaxRows() > rows) out.getRange(rows + 1, 1, out.getMaxRows() - rows, out.getMaxColumns()).clearContent();
      if (out.getMaxColumns() > cols) out.getRange(1, cols + 1, rows, out.getMaxColumns() - cols).clearContent();
      out.setFrozenRows(1);
      props.setProperty('salin.hash', hash);
    }
    props.setProperty('salin.stamp', stamp);
  } finally {
    lock.releaseLock();
  }
}

// Tandai plan yang sudah punya ticket. Kunci plan ALL OPS dibuat dari isinya, jadi berubah bila Admin
// melengkapi No PO belakangan; ticket yang kuncinya hilang dicocokkan lagi lewat tanggal + customer + plat.
function linkTickets_(plans, tickets) {
  const live = tickets.filter(function (t) { return t.planNo !== '' && t.status !== ST.VOID; });
  const byKey = {};
  live.forEach(function (t) { byKey[t.planNo] = t; });
  const found = {};
  plans.forEach(function (p) {
    const t = byKey[p.no];
    p.ticketId = t ? t.ticketId : '';
    if (t) found[t.ticketId] = true;
  });
  const lost = live.filter(function (t) { return !found[t.ticketId] && String(t.planNo).indexOf('OPS|') === 0; });
  const rules = [
    function (p, t) { return p.alt === t.planNo; },   // No PO diisi setelah ticket dibuat
    function (p, t) { return p.tanggal === t.tanggal && p.customer === t.customer && normPlat_(p.noPlat) === normPlat_(t.noPlat); }   // isi plan lain berubah
  ];
  rules.forEach(function (rule) {
    lost.forEach(function (t) {
      if (found[t.ticketId]) return;
      const p = plans.filter(function (p) { return p.ext && !p.ticketId && rule(p, t); })[0];
      if (p) { p.ticketId = t.ticketId; t.planNo = p.no; found[t.ticketId] = true; }
    });
  });
  plans.forEach(function (p) { if (p.ext && p.ticketId) p.statusPlan = 'Ticketed'; });   // status ticket disimpan di aplikasi, bukan di ALL OPS
  return plans;
}

function isActive_(t) { return t.status !== ST.OUT && t.status !== ST.VOID; }

// ------------------------------------------------------------
// READ: dashboard
// ------------------------------------------------------------
const DASH_KEY = 'trcm.dash', DASH_TTL = 5;   // detik

// Banyak perangkat polling bersamaan -> cukup satu kali baca Sheet per DASH_TTL detik
function dashboardCached_() {
  const cache = CacheService.getScriptCache();
  try {
    const hit = cache.get(DASH_KEY);
    if (hit) return JSON.parse(hit);
  } catch (e) { /* cache gagal, baca langsung */ }
  const data = dashboard_();
  try {
    const json = JSON.stringify(data);
    if (json.length < 90000) cache.put(DASH_KEY, json, DASH_TTL);   // batas CacheService 100 KB
  } catch (e) { /* abaikan */ }
  return data;
}

function tickets_() {
  const from = daysAgoStr_(DAYS_BACK);
  return denganKomentar_(readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length)
    .map(toTicket_)
    .filter(function (t) { return t.ticketId && t.status !== ST.VOID && (isActive_(t) || t.tanggal >= from || t.outAt.slice(0, 10) >= from); }));
}

// Komentar Management, ditempel ke ticket-nya (terlama di atas)
function denganKomentar_(tickets) {
  const map = {};
  readRows_(sheet_(SHEETS.KOMENTAR), HEADERS.Komentar.length).forEach(function (r) {
    const id = cellText_(r.v[1]);
    (map[id] = map[id] || []).push({ at: cellText_(r.v[0], 'datetime'), name: cellText_(r.v[3]), text: cellText_(r.v[4]) });
  });
  tickets.forEach(function (t) { t.comments = map[t.ticketId] || []; });
  return tickets;
}

// payload: { ticketId, text }. Hanya untuk truk yang prosesnya masih berjalan.
function comment_(d, req) {
  const id = clean_(d.ticketId, 40, 'Kode ticket', true);
  const text = clean_(d.text, 300, 'Komentar', true);
  const t = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_).filter(function (x) { return x.ticketId === id; })[0];
  if (!t) throw new UserError('Ticket tidak ditemukan.');
  if (!isActive_(t)) throw new UserError('Truk ini sudah ' + (t.status === ST.VOID ? 'dibatalkan' : 'keluar') + ', komentar tidak bisa ditambahkan.');
  sheet_(SHEETS.KOMENTAR).appendRow([nowStr_(), t.ticketId, t.noPlat, clean_(req.name, 40, '', false) || 'Management', text, t.status]);
  return denganKomentar_([t])[0];
}

// Membuka spreadsheet ALL OPS adalah bagian paling lambat, jadi hasilnya disimpan 60 detik (khusus tampilan)
function sourcePlansCached_() {
  const cache = CacheService.getScriptCache(), key = 'trcm.ops';
  try {
    const hit = cache.get(key);
    if (hit) return JSON.parse(hit);
  } catch (e) { /* baca langsung */ }
  const data = sourcePlans_();
  try {
    const json = JSON.stringify(data);
    if (json.length < 90000) cache.put(key, json, 60);
  } catch (e) { /* abaikan */ }
  return data;
}

function dashboard_() {
  const from = daysAgoStr_(DAYS_BACK);
  const tickets = tickets_();

  const all = readRows_(sheet_(SHEETS.PLAN), HEADERS.Admin_Plan.length).map(toPlan_).concat(sourcePlansCached_());
  const plans = linkTickets_(all, tickets).filter(function (p) { return p.no && p.tanggal >= from; });

  return { plans: plans, tickets: tickets, today: todayStr_(), serverNow: nowStr_(), holidays: holidays_() };
}

// ------------------------------------------------------------
// WRITE: Admin Plan
// ------------------------------------------------------------
function addPlan_(d, req) {
  const plan = {
    tanggal: checkDate_(d.tanggal),
    waktu: checkTime_(d.waktu),
    noPlat: checkPlat_(d.noPlat),
    driver: '',
    customer: clean_(d.customer, 60, 'Customer', true),
    origin: clean_(d.origin, 80, 'Origin', false),
    noPoDo: clean_(d.noPoDo, 200, 'No PO/DO', true),
    jenisTransaksi: oneOf_(d.jenisTransaksi, TRX_TYPES, 'Jenis transaksi'),
    jenisTruck: oneOf_(d.jenisTruck, TRUCK_TYPES, 'Jenis truck'),
    jenisBarang: '',
    tujuan: ''
  };

  const sh = sheet_(SHEETS.PLAN);
  const rows = readRows_(sh, HEADERS.Admin_Plan.length);
  let maxNo = 0;
  rows.forEach(function (r) {
    const p = toPlan_(r);
    if (p.no > maxNo) maxNo = p.no;
    if (p.tanggal === plan.tanggal && normPlat_(p.noPlat) === normPlat_(plan.noPlat) && p.statusPlan === 'Planned') {
      throw new UserError('Plan untuk ' + plan.noPlat + ' pada ' + plan.tanggal + ' sudah ada (No ' + p.no + ').');
    }
  });

  plan.no = maxNo + 1;
  plan.statusPlan = 'Planned';
  sh.appendRow([plan.no, plan.tanggal, plan.waktu, plan.noPlat, plan.driver, plan.jenisBarang, plan.tujuan, 'Planned', nowStr_(), clean_(req.name, 40, '', false) || 'Admin',
    plan.jenisTransaksi, plan.jenisTruck, plan.noPoDo, plan.customer, plan.origin]);
  return plan;
}

function cancelPlan_(d) {
  const sh = sheet_(SHEETS.PLAN);
  const hit = readRows_(sh, HEADERS.Admin_Plan.length).filter(function (r) { return Number(r.v[P.NO]) === Number(d.no); })[0];
  if (!hit) throw new UserError('Plan tidak ditemukan.');
  const status = cellText_(hit.v[P.STATUS]) || 'Planned';
  if (status !== 'Planned') throw new UserError('Plan berstatus ' + status + ', tidak bisa dibatalkan.');
  sh.getRange(hit.row, P.STATUS + 1).setValue('Cancelled');
  return { no: Number(d.no), statusPlan: 'Cancelled' };
}

// Hapus plan. Bila sudah punya ticket, boleh hanya selama truk belum mulai bongkar
// (Waiting Bongkar); ticket-nya ditandai 'Dibatalkan' dan hilang dari tampilan.
function deletePlan_(d, req) {
  const no = Number(d.no);
  const psh = sheet_(SHEETS.PLAN);
  const hit = readRows_(psh, HEADERS.Admin_Plan.length).filter(function (r) { return Number(r.v[P.NO]) === no; })[0];
  if (!hit) throw new UserError('Plan tidak ditemukan.');
  const by = clean_(req.name, 40, '', false) || req.role;

  const tsh = sheet_(SHEETS.TICKET);
  const tk = readRows_(tsh, HEADERS.Tickets.length).filter(function (r) {
    return r.v[T.PLAN] !== '' && Number(r.v[T.PLAN]) === no && cellText_(r.v[T.STATUS]) !== ST.VOID;
  })[0];
  let voided = '';
  if (tk) {
    const st = cellText_(tk.v[T.STATUS]);
    if (st !== ST.WAIT) throw new UserError('Truk sudah diproses (' + st + '), plan tidak bisa dihapus.');
    voided = String(tk.v[T.ID]);
    tsh.getRange(tk.row, T.STATUS + 1).setValue(ST.VOID);
    tsh.getRange(tk.row, T.UPDATED + 1).setValue(nowStr_());
    log_(voided, cellText_(tk.v[T.PLAT]), req.role, ST.VOID, by, 'Plan #' + no + ' dihapus Admin');
  }
  psh.deleteRow(hit.row);
  return { no: no, deleted: true, ticketId: voided };
}

// ------------------------------------------------------------
// WRITE: Ticket
// ------------------------------------------------------------
function activeTicketByPlat_(tickets, plat) {
  const n = normPlat_(plat);
  for (let i = tickets.length - 1; i >= 0; i--) {
    if (isActive_(tickets[i]) && normPlat_(tickets[i].noPlat) === n) return tickets[i];
  }
  return null;
}

function nextTicketId_(tickets) {
  const prefix = 'TKT-' + Utilities.formatDate(new Date(), TZ, 'yyyyMMdd') + '-';
  let max = 0;
  tickets.forEach(function (t) {
    if (t.ticketId.indexOf(prefix) === 0) {
      const n = parseInt(t.ticketId.substring(prefix.length), 10);
      if (n > max) max = n;
    }
  });
  return prefix + ('0000' + (max + 1)).slice(-4);
}

function createTicket_(data, createdBy, tickets) {
  const sh = sheet_(SHEETS.TICKET);
  const id = nextTicketId_(tickets);
  const now = nowStr_();
  sh.appendRow([
    id, data.planNo === '' ? '' : data.planNo, data.tanggal, data.noPlat, data.driver, data.jenisBarang, data.tujuan,
    ST.WAIT, createdBy, now, now, data.notes || '', '', '', '', '',
    data.jenisTransaksi || '', data.jenisTruck || '', data.noPoDo || '', data.customer || '', data.origin || ''
  ]);
  log_(id, data.noPlat, 'security', ST.WAIT, createdBy, 'Ticket dibuat');
  return {
    ticketId: id, planNo: data.planNo, tanggal: data.tanggal, noPlat: data.noPlat, driver: data.driver,
    jenisBarang: data.jenisBarang, tujuan: data.tujuan, status: ST.WAIT, createdBy: createdBy,
    createdAt: now, updatedAt: now, notes: data.notes || '', startAt: '', finishAt: '', outAt: '', dock: 0,
    jenisTransaksi: data.jenisTransaksi || '', jenisTruck: data.jenisTruck || '', noPoDo: data.noPoDo || '', customer: data.customer || '', origin: data.origin || ''
  };
}

function ticketFromPlan_(d, req) {
  const planRows = readRows_(sheet_(SHEETS.PLAN), HEADERS.Admin_Plan.length);
  const hit = planRows.filter(function (r) { return String(r.v[P.NO]) === String(d.no); })[0];
  const tickets = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_);
  const plan = hit ? toPlan_(hit) : linkTickets_(sourcePlans_(), tickets).filter(function (p) { return p.no === String(d.no); })[0];
  if (!plan) throw new UserError('Plan tidak ditemukan.');
  if (plan.statusPlan === 'Cancelled') throw new UserError('Plan ini sudah dibatalkan Admin.');
  if (plan.statusPlan === 'Ticketed') throw new UserError('Ticket untuk plan ini sudah dibuat.');

  // Security boleh mengoreksi No plat, Driver, Customer, Origin, Jenis transaksi, Jenis truck, dan No PO/DO; field lain tetap milik Admin
  const edits = [];
  [
    { key: 'noPlat', col: P.PLAT, label: 'No plat', read: function () { return checkPlat_(d.noPlat); } },
    { key: 'customer', col: P.CUST, label: 'Customer', read: function () { return clean_(d.customer, 60, 'Customer', true); } },
    { key: 'jenisTruck', col: P.TRUCK, label: 'Jenis truck', read: function () { return d.jenisTruck && d.jenisTruck === plan.jenisTruck ? plan.jenisTruck : oneOf_(d.jenisTruck, TRUCK_TYPES, 'Jenis truck'); } },
    { key: 'origin', col: P.ORIGIN, label: 'Origin', read: function () { return clean_(d.origin, 80, 'Origin', false); } },
    { key: 'driver', col: P.DRIVER, label: 'Driver', read: function () { return clean_(d.driver, 60, 'Driver', true); } },
    { key: 'jenisTransaksi', col: P.TRX, label: 'Jenis transaksi', read: function () { return d.jenisTransaksi && d.jenisTransaksi === plan.jenisTransaksi ? plan.jenisTransaksi : oneOf_(d.jenisTransaksi, TRX_TYPES, 'Jenis transaksi'); } },
    { key: 'noPoDo', col: P.PODO, label: 'No PO/DO', read: function () { return clean_(d.noPoDo, 200, 'No PO/DO', !!plan.noPoDo); } }   // plan tanpa PO: boleh kosong
  ].forEach(function (f) {
    if (d[f.key] === undefined) return;   // tidak dikirim = pakai isi plan
    const val = f.read();
    if (val === plan[f.key]) return;
    edits.push({ col: f.col, value: val, label: f.label, note: f.label + ': ' + (plan[f.key] || '-') + ' → ' + val });
    plan[f.key] = val;
  });
  // Plan dari ALL OPS bisa kosong / berisi teks bukan plat; wajib plat valid sebelum jadi ticket
  checkPlat_(plan.noPlat);

  // No plat diganti: jangan sampai bentrok dengan plan lain di tanggal yang sama.
  // Plan ALL OPS dilewati karena satu truk wajar punya beberapa baris (beberapa DO / RIT).
  if (!plan.ext && edits.some(function (e) { return e.col === P.PLAT; })) {
    const other = planRows.map(toPlan_).filter(function (p) {
      return p.no !== plan.no && p.statusPlan === 'Planned' && p.tanggal === plan.tanggal && normPlat_(p.noPlat) === normPlat_(plan.noPlat);
    })[0];
    if (other) throw new UserError(plan.noPlat + ' sudah ada di plan No ' + other.no + '. Buat ticket dari plan tersebut.');
  }
  const dup = activeTicketByPlat_(tickets, plan.noPlat);
  if (dup) throw new UserError('Truk ' + plan.noPlat + ' masih punya ticket aktif (' + dup.ticketId + ', ' + dup.status + ').');

  const by = clean_(req.name, 40, '', false) || 'Security';
  const ticket = createTicket_({
    planNo: plan.no, tanggal: plan.tanggal, noPlat: plan.noPlat, driver: plan.driver,
    jenisBarang: plan.jenisBarang, tujuan: plan.tujuan, notes: 'Dari Admin Plan',
    jenisTransaksi: plan.jenisTransaksi, jenisTruck: plan.jenisTruck, noPoDo: plan.noPoDo, customer: plan.customer, origin: plan.origin
  }, by, tickets);

  if (hit) {   // hanya plan buatan aplikasi yang ditulis balik; ALL OPS tidak diubah
    const psh = sheet_(SHEETS.PLAN);
    edits.forEach(function (e) { psh.getRange(hit.row, e.col + 1).setValue(e.value); });
    psh.getRange(hit.row, P.STATUS + 1).setValue('Ticketed');
  }
  if (edits.length) log_(ticket.ticketId, ticket.noPlat, 'security', ST.WAIT, by, 'Plan #' + plan.no + ' diubah Security. ' + edits.map(function (e) { return e.note; }).join('; '));
  ticket.diubah = edits.map(function (e) { return e.label; });
  return ticket;
}

function ticketManual_(d, req) {
  const noPlat = checkPlat_(d.noPlat);
  const data = {
    planNo: '',
    tanggal: todayStr_(),
    noPlat: noPlat,
    driver: clean_(d.driver, 60, 'Driver', true),
    customer: clean_(d.customer, 60, 'Customer', true),
    origin: clean_(d.origin, 80, 'Origin', false),
    noPoDo: clean_(d.noPoDo, 200, 'No PO/DO', true),
    jenisTransaksi: oneOf_(d.jenisTransaksi, TRX_TYPES, 'Jenis transaksi'),
    jenisTruck: oneOf_(d.jenisTruck, TRUCK_TYPES, 'Jenis truck'),
    jenisBarang: '',
    tujuan: '',
    notes: 'Dibuat manual (tidak ada di plan)'
  };

  // Bila truk ini sebenarnya ada di plan hari ini, arahkan memakai plan
  const all = readRows_(sheet_(SHEETS.PLAN), HEADERS.Admin_Plan.length).map(toPlan_).concat(sourcePlans_());
  const inPlan = linkTickets_(all, readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_)).filter(function (p) {
    return p.statusPlan === 'Planned' && p.tanggal === data.tanggal && normPlat_(p.noPlat) === normPlat_(noPlat);
  })[0];
  if (inPlan) throw new UserError(noPlat + ' ada di Admin Plan hari ini. Buat ticket dari daftar plan.');

  const tickets = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_);
  const dup = activeTicketByPlat_(tickets, noPlat);
  if (dup) throw new UserError('Truk ' + noPlat + ' masih punya ticket aktif (' + dup.ticketId + ', ' + dup.status + ').');

  return createTicket_(data, clean_(req.name, 40, '', false) || 'Security', tickets);
}

// ------------------------------------------------------------
// WRITE: Scan barcode (Start / Finish / Truck Out)
// payload: { type: 'start'|'finish'|'truckout', code: 'TKT-...' atau no plat }
// ------------------------------------------------------------
function scan_(d, req) {
  const act = SCAN_ACTIONS[String(d.type)];
  if (!act) throw new UserError('Jenis scan tidak dikenal.');
  if (req.role !== act.role) throw new UserError(act.label + ' hanya untuk role ' + act.role + '.');

  const code = clean_(d.code, 40, 'Kode ticket', true).toUpperCase();
  const sh = sheet_(SHEETS.TICKET);
  const rows = readRows_(sh, HEADERS.Tickets.length);

  // Cari: persis Ticket ID dulu, lalu No Plat (ticket aktif terbaru)
  let hit = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i].v[T.ID]).toUpperCase() === code) { hit = rows[i]; break; }
  }
  if (!hit) {
    const n = normPlat_(code);
    for (let j = rows.length - 1; j >= 0; j--) {
      if (normPlat_(rows[j].v[T.PLAT]) === n && cellText_(rows[j].v[T.STATUS]) !== ST.OUT && cellText_(rows[j].v[T.STATUS]) !== ST.VOID) { hit = rows[j]; break; }
    }
  }
  if (!hit) throw new UserError('Ticket "' + code + '" tidak ditemukan. Periksa barcode atau no plat.');

  const t = toTicket_(hit);

  if (t.status === act.to) {
    const when = { start: t.startAt, finish: t.finishAt, truckout: t.outAt }[d.type];
    throw new UserError('Sudah berstatus ' + t.status + (when ? ' sejak ' + when : '') + '.');
  }
  if (t.status !== act.from) {
    throw new UserError('Ticket berstatus "' + t.status + '". ' + act.label + ' butuh status "' + act.from + '".');
  }

  // Dock: dipilih checker, atau otomatis dock kosong pertama (hanya saat Start Loading)
  let dock = 0;
  if (d.type === 'start') {
    const used = {};
    rows.map(toTicket_).forEach(function (x) {
      if (x.dock > 0 && x.status === ST.LOADING) used[x.dock] = x.noPlat;   // selesai bongkar = truk sudah keluar dari dock
    });
    const want = d.dock === undefined || d.dock === '' || d.dock === null ? 0 : Number(d.dock);
    if (want) {
      if (!(want >= 1 && want <= DOCK_COUNT) || want !== Math.floor(want)) throw new UserError('Dock tidak valid.');
      if (used[want]) throw new UserError('Dock ' + dockName_(want) + ' sedang dipakai ' + used[want] + '.');
      dock = want;
    } else {
      for (let n = 1; n <= DOCK_COUNT; n++) { if (!used[n]) { dock = n; break; } }
      if (!dock) throw new UserError('Semua dock penuh. Tunggu ada truk yang selesai bongkar.');
    }
  }

  const now = nowStr_();
  const rowVals = hit.v.slice();
  if (dock) rowVals[T.DOCK] = dock;
  rowVals[T.STATUS] = act.to;
  rowVals[T.UPDATED] = now;
  rowVals[act.col] = now;
  sh.getRange(hit.row, 1, 1, rowVals.length).setValues([rowVals]);

  const by = clean_(req.name, 40, '', false) || req.role;
  log_(t.ticketId, t.noPlat, req.role, act.to, by, act.label + (dock ? ' - Dock ' + dockName_(dock) : ''));

  t.status = act.to;
  t.updatedAt = now;
  if (d.type === 'start') { t.startAt = now; t.dock = dock; }
  if (d.type === 'finish') t.finishAt = now;
  if (d.type === 'truckout') t.outAt = now;
  return t;
}

// ------------------------------------------------------------
// WRITE: Koreksi salah scan
// payload: { ticketId, mode: 'undo'|'void', status: status yang dilihat pengguna, reason, dock? }
// ------------------------------------------------------------
// Siapa boleh apa, menurut status ticket. Harus sama dengan FIX di index.html.
const FIX = {
  undo: { 'Sedang Bongkar': ['checker', 'admin'], 'Selesai Bongkar': ['checker', 'admin'], 'Truck Keluar': ['security', 'admin'] },
  void: { 'Waiting Bongkar': ['security', 'admin'], 'Sedang Bongkar': ['checker', 'admin'], 'Selesai Bongkar': ['checker', 'admin'], 'Truck Keluar': ['admin'] }
};

function correct_(d, req) {
  const mode = d.mode === 'void' ? 'void' : (d.mode === 'undo' ? 'undo' : '');
  if (!mode) throw new UserError('Jenis koreksi tidak dikenal.');
  const reason = clean_(d.reason, 150, 'Alasan', true);
  const sh = sheet_(SHEETS.TICKET);
  const rows = readRows_(sh, HEADERS.Tickets.length);
  const hit = rows.filter(function (r) { return String(r.v[T.ID]) === String(d.ticketId); })[0];
  if (!hit) throw new UserError('Ticket tidak ditemukan.');
  const t = toTicket_(hit);
  if (t.status !== d.status) throw new UserError('Status sudah berubah menjadi "' + t.status + '". Muat ulang lalu coba lagi.');
  if ((FIX[mode][t.status] || []).indexOf(req.role) === -1) throw new UserError('Role ' + req.role + ' tidak berhak mengoreksi ticket berstatus "' + t.status + '".');

  const rowVals = hit.v.slice();
  const now = nowStr_();
  const before = t.status;
  let note;
  if (mode === 'void') {
    t.status = ST.VOID;
    t.updatedAt = now;
    note = 'Ticket dibatalkan';
  } else {
    const all = rows.map(toTicket_).filter(function (x) { return x.ticketId !== t.ticketId; });
    if (before === ST.LOADING) {
      t.status = ST.WAIT; t.updatedAt = t.createdAt; t.startAt = ''; t.dock = 0;
      rowVals[T.START] = ''; rowVals[T.DOCK] = '';
    } else if (before === ST.DONE) {
      const dock = Number(d.dock) || t.dock;
      if (dock) {
        if (!(dock >= 1 && dock <= DOCK_COUNT) || dock !== Math.floor(dock)) throw new UserError('Dock tidak valid.');
        const busy = all.filter(function (x) { return x.status === ST.LOADING && x.dock === dock; })[0];
        if (busy) throw new UserError('Dock ' + dockName_(dock) + ' sedang dipakai ' + busy.noPlat + '. Pilih dock lain.');
      }
      t.status = ST.LOADING; t.updatedAt = t.startAt; t.finishAt = ''; t.dock = dock;
      rowVals[T.FINISH] = ''; rowVals[T.DOCK] = dock || '';
    } else {
      const dup = activeTicketByPlat_(all, t.noPlat);
      if (dup) throw new UserError('Truk ' + t.noPlat + ' sudah punya ticket aktif lain (' + dup.ticketId + ').');
      t.status = ST.DONE; t.updatedAt = t.finishAt; t.outAt = '';
      rowVals[T.OUT] = '';
    }
    note = 'Status dikembalikan';
  }
  rowVals[T.STATUS] = t.status;
  rowVals[T.UPDATED] = t.updatedAt || now;
  sh.getRange(hit.row, 1, 1, rowVals.length).setValues([rowVals]);

  // Plan buatan aplikasi dikembalikan ke "belum ticket" (plan ALL OPS otomatis, karena ticket batal diabaikan)
  if (mode === 'void' && typeof t.planNo === 'number') {
    const psh = sheet_(SHEETS.PLAN);
    const p = readRows_(psh, HEADERS.Admin_Plan.length).filter(function (r) { return Number(r.v[P.NO]) === t.planNo; })[0];
    if (p && cellText_(p.v[P.STATUS]) === 'Ticketed') psh.getRange(p.row, P.STATUS + 1).setValue('Planned');
  }
  const by = clean_(req.name, 40, '', false) || req.role;
  log_(t.ticketId, t.noPlat, req.role, t.status, by, note + ' (dari ' + before + '). Alasan: ' + reason);
  return t;
}

// Nama per langkah. Baris koreksi tidak dihitung; scan ulang menimpa scan sebelumnya.
// Cocokkan no plat, kode ticket, customer, PO/DO, driver, origin. Harus sama dengan matchFind di index.html.
// Ticket (selain yang dibatalkan) yang dibuat pada from..to, plus 1 hari sesudahnya untuk Shift 2 yang lewat tengah malam
function summaryData_(from, to) {
  const ok = /^\d{4}-\d{2}-\d{2}$/;
  if (!ok.test(String(from)) || !ok.test(String(to)) || from > to) throw new UserError('Rentang tanggal tidak valid.');
  const akhir = new Date(Date.parse(to + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const rows = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_)
    .filter(function (t) { const d = t.createdAt.slice(0, 10); return t.ticketId && t.status !== ST.VOID && d >= from && d <= akhir; })
    .map(function (t) {
      return { ticketId: t.ticketId, noPlat: t.noPlat, driver: t.driver, createdAt: t.createdAt, startAt: t.startAt, finishAt: t.finishAt, outAt: t.outAt, status: t.status, customer: t.customer, jenisTruck: t.jenisTruck };
    });
  return { tickets: rows, plans: planCounts_(from, to), holidays: holidays_(), serverNow: nowStr_() };
}

// Jumlah appointment (tanpa yang dibatalkan) per tanggal dari..sampai: plan Admin di aplikasi + ALL OPS.
// null kalau tidak bisa dibaca, supaya Summary tetap tampil.
function planCounts_(from, to) {
  const n = {};
  // hasil: { tanggal: { customer: jumlah } } supaya bisa disaring per customer
  const tambah = function (p) {
    if (p.tanggal < from || p.tanggal > to || p.statusPlan === 'Cancelled') return;
    const c = String(p.customer || '').trim(), hari = n[p.tanggal] || (n[p.tanggal] = {});
    hari[c] = (hari[c] || 0) + 1;
  };
  try {
    readRows_(sheet_(SHEETS.PLAN), HEADERS.Admin_Plan.length).map(toPlan_).forEach(function (p) { if (p.no) tambah(p); });
    const ss = SpreadsheetApp.openById(SOURCE_PLAN.id), sh = ss.getSheetByName(SOURCE_PLAN.sheet);
    const last = sh.getLastRow();
    if (last >= 2) {
      const tz = ss.getSpreadsheetTimeZone();
      // kolom tanggal dulu, lalu hanya blok baris yang masuk rentang
      const dates = sh.getRange(2, SRC.DATE + 1, last - 1, 1).getValues().map(function (r) { return srcDate_(r[0], tz); });
      let lo = 0, hi = -1;
      dates.forEach(function (d, i) { if (d && d >= from && d <= to) { if (hi < 0) lo = i; hi = i; } });
      if (hi >= 0) sh.getRange(2 + lo, 1, hi - lo + 1, SRC.STATUS + 1).getValues().forEach(function (v) {
        const p = toSourcePlan_(v, tz);
        if (p.tanggal && p.customer) tambah(p);
      });
    }
  } catch (e) {
    console.error(e);
    return null;
  }
  return n;
}

// Komentar pada from..to (terbaru di atas, maks 200) beserta ticket-nya, termasuk yang sudah keluar / dibatalkan
function komentarData_(from, to) {
  const ok = /^\d{4}-\d{2}-\d{2}$/;
  if (!ok.test(String(from)) || !ok.test(String(to)) || from > to) throw new UserError('Rentang tanggal tidak valid.');
  const items = readRows_(sheet_(SHEETS.KOMENTAR), HEADERS.Komentar.length).map(function (r) {
    return { at: cellText_(r.v[0], 'datetime'), ticketId: cellText_(r.v[1]), noPlat: cellText_(r.v[2]),
      name: cellText_(r.v[3]), text: cellText_(r.v[4]), statusThen: cellText_(r.v[5]) };
  }).filter(function (c) { const d = c.at.slice(0, 10); return c.ticketId && d >= from && d <= to; }).slice(-200).reverse();
  const perlu = {};
  items.forEach(function (c) { perlu[c.ticketId] = true; });
  const tickets = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length).map(toTicket_).filter(function (t) { return perlu[t.ticketId]; });
  return { items: items, tickets: denganKomentar_(tickets) };
}

// Sheet Hari_Libur: kolom A boleh 2027-01-01 atau 01/01/2027
function holidays_() {
  return readRows_(sheet_(SHEETS.LIBUR), 2).map(function (r) {
    const s = cellText_(r.v[0]).trim();
    const m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(s);
    return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : s.slice(0, 10);
  }).filter(function (s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); });
}

function searchTickets_(query) {
  const q = clean_(query, 60, 'Kata pencarian', true).toLowerCase();
  if (q.length < 3) return [];
  const plat = normPlat_(q);
  const hasil = readRows_(sheet_(SHEETS.TICKET), HEADERS.Tickets.length)
    .map(toTicket_)
    .filter(function (t) {
      return t.ticketId && t.status !== ST.VOID && ((plat && normPlat_(t.noPlat).indexOf(plat) >= 0) ||
        [t.ticketId, t.customer, t.noPoDo, t.driver, t.origin].join('\n').toLowerCase().indexOf(q) >= 0);
    })
    .slice(-50).reverse();   // 50 terbaru
  return denganKomentar_(hasil);
}

function ticketLog_(ticketId) {
  const id = clean_(ticketId, 40, 'Kode ticket', true);
  const sh = sheet_(SHEETS.LOG);
  const last = sh.getLastRow();
  const by = {};
  if (last < 2) return by;
  const steps = { create: 'Ticket dibuat', start: SCAN_ACTIONS.start.label, finish: SCAN_ACTIONS.finish.label, truckout: SCAN_ACTIONS.truckout.label };
  sh.getRange(2, 2, last - 1, 1).createTextFinder(id).matchEntireCell(true).findAll().forEach(function (cell) {
    const v = sh.getRange(cell.getRow(), 1, 1, HEADERS.Scan_Log.length).getValues()[0];
    const note = String(v[6]);
    Object.keys(steps).forEach(function (k) { if (note.indexOf(steps[k]) === 0) by[k] = String(v[5]); });
  });
  return by;
}

function log_(ticketId, noPlat, role, statusBaru, scannerBy, keterangan) {
  sheet_(SHEETS.LOG).appendRow([nowStr_(), ticketId, noPlat, role, statusBaru, scannerBy, keterangan]);
}

// ------------------------------------------------------------
// SETUP (jalankan sekali dari menu TRCM > Siapkan sheet)
// ------------------------------------------------------------
function setup() {
  Object.keys(HEADERS).forEach(function (name) { sheet_(name); });
  const def = ss_().getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss_().getSheets().length > 1) ss_().deleteSheet(def);
  SpreadsheetApp.getActive().toast('Sheet TRCM siap dipakai.', 'TRCM', 5);
}

// Data contoh untuk uji coba (jalankan dari menu TRCM > Isi data contoh)
function seedDemo() {
  setup();
  const today = todayStr_();
  const sample = [
    ['08:00', 'B 9051 KYA', 'Budi Santoso', 'PO-0001', 'Inbound', 'Wingbox', 'PT Sinar Abadi'],
    ['09:30', 'B 9372 TXC', 'Andi Pratama', 'DO-0002', 'Outbound', 'CDD', 'PT Maju Jaya'],
    ['11:00', 'F 8123 GH', 'Rudi Hartono', 'PO-0003', 'Inbound', '40 Feet Container', 'CV Berkah']
  ];
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    sample.forEach(function (s) {
      try {
        addPlan_({ tanggal: today, waktu: s[0], noPlat: s[1], driver: s[2], noPoDo: s[3], customer: s[6], jenisTransaksi: s[4], jenisTruck: s[5] }, { name: 'Seed' });
      } catch (e) { /* sudah ada, lewati */ }
    });
  } finally {
    lock.releaseLock();
  }
  SpreadsheetApp.getActive().toast('Data contoh ditambahkan.', 'TRCM', 5);
}
