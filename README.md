# Wonderia Squad Game — PWA (GitHub Pages + Apps Script)

## Isi folder
- `index.html` — aplikasi (peserta & admin), `config.js` — URL Web App, `gas-bridge.js` — penghubung ke Apps Script
- `manifest.webmanifest`, `sw.js`, `icons/` — agar bisa dipasang sebagai aplikasi
- `Code.gs` — backend Apps Script (TIDAK perlu Index.html di Apps Script)

## 1. Backend (Apps Script)
1. Buka proyek Apps Script lama (atau buat baru dari Spreadsheet database). Ganti isi `Code.gs` dengan file ini. `Index.html` di Apps Script boleh dihapus.
2. Jalankan `setupDatabase()` sekali (kalau proyek baru), lalu `showLinks()` untuk melihat PIN admin (ganti dengan `setAdminPin('PIN-BARU')`).
3. Deploy > New deployment > Web app > Execute as: **Me**, Who has access: **Anyone**. Salin URL berakhiran `/exec`.
   (Kalau mengubah kode lagi: Deploy > Manage deployments > Edit > New version.)

## 2. Frontend (GitHub Pages)
1. Edit `config.js`, tempel URL `/exec` pada `GAS_URL`.
2. Upload semua isi folder ke repository GitHub (termasuk `.nojekyll`), Settings > Pages > Deploy from branch `main` / root.
3. Peserta: `https://USERNAME.github.io/REPO/`  ·  Admin: `https://USERNAME.github.io/REPO/?mode=admin`
   Link & QR peserta di dashboard admin otomatis memakai alamat GitHub Pages.

## Catatan
- Setelah mengganti file di GitHub, buka ulang aplikasi 2x (atau hard refresh) agar versi baru terbaca.
- Hanya fungsi di `API_WHITELIST_` yang bisa dipanggil dari luar; fungsi pengaturan (setAdminPin, setupDatabase, dll.) tidak terbuka.
