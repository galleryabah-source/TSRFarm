# ADR-0001 — Isolasi Database TSRFarm pada Schema PostgreSQL Khusus

- **Status:** Proposed
- **Tanggal:** 2026-12-17
- **Konteks:** TSRFarm menggunakan proyek Supabase `galleryabah` yang juga menampung aplikasi lain.
- **Keputusan:** Seluruh objek database TSRFarm ditempatkan pada schema PostgreSQL `tsrfarm`; schema tidak diekspos melalui Supabase Data API. Akses operasional dilakukan melalui Fastify API dengan role database khusus berhak minimum.

## 1. Tujuan dan batas isolasi

Pemisahan schema dimaksudkan untuk mencegah pencampuran objek database dan akses aplikasi secara tidak sengaja. Ini adalah isolasi logis, bukan isolasi fisik: kapasitas PostgreSQL, compute, backup, administrasi proyek, dan failure domain tetap berbagi proyek Supabase `galleryabah`.

Objek yang sudah ada di schema `public` dan schema sistem Supabase tidak boleh diubah oleh migrasi TSRFarm.

## 2. Kondisi remote yang telah diverifikasi

Pada proyek `galleryabah` (ref `dwgmvwgzyzlvflrubiax`):

- PostgreSQL 17.6; proyek berstatus `ACTIVE_HEALTHY`.
- Schema `tsrfarm` telah dibuat dengan owner `postgres`.
- ACL schema hanya memberikan `USAGE, CREATE` kepada owner `postgres`.
- `anon`, `authenticated`, dan `service_role` tidak memiliki `USAGE` pada schema tersebut.
- Schema masih kosong (0 tabel/view/sequence).
- Tidak ada tabel atau data aplikasi yang diubah saat bootstrap schema.

## 3. Temuan kompatibilitas repository

Migration TSRFarm menggunakan nama objek tanpa schema (unqualified), sehingga migration, seed, test, dan API harus memakai `search_path` yang benar. Search path yang menyertakan `public` berisiko membuat query jatuh ke objek aplikasi lain jika objek TSRFarm tidak ditemukan. Karena itu, search path runtime dan migration dibatasi hanya ke `tsrfarm` (PostgreSQL tetap menempatkan `pg_catalog` secara implisit sebelum schema lain).

Ada pula fungsi pada migration offline-sync yang secara eksplisit merujuk ke `public.tenants` dan `public.sync_changes`. Referensi tersebut harus dipindahkan ke `tsrfarm` sebelum migration dijalankan di proyek bersama.

## 4. Kontrak implementasi

Sebelum migration domain pertama diterapkan pada proyek Supabase bersama, perubahan berikut harus selesai dalam satu PR terisolasi:

1. Semua migration TSRFarm dijalankan dengan `search_path` yang eksplisit dan transaction-local, dengan `tsrfarm` sebagai schema pertama.
2. Semua fungsi database memakai `search_path` aman dan referensi objek TSRFarm yang eksplisit ke `tsrfarm`; tidak boleh ada asumsi bahwa tabel TSRFarm berada di `public`.
3. Seed dan smoke test dijalankan pada schema `tsrfarm`, bukan pada `public`.
4. CI membuat schema `tsrfarm` di database PostgreSQL ephemeral sebelum migration pertama, lalu memverifikasi tidak ada objek TSRFarm yang tercipta di `public`.
5. Fastify pool mengatur search path koneksi secara eksplisit hanya ke `tsrfarm`; query aplikasi tidak boleh jatuh ke tabel bernama sama milik aplikasi lain di `public`.
6. Role runtime TSRFarm memperoleh `USAGE` pada schema `tsrfarm`, tanpa `CREATE`, dan hanya grant tabel/sequence yang diperlukan. Role tersebut `NOLOGIN`, bukan owner, bukan superuser, dan tidak memiliki `BYPASSRLS`, `CREATEDB`, atau `CREATEROLE`. Login backend mewarisi role runtime terbatas dan juga tidak memiliki atribut elevated.
7. Schema `tsrfarm` tetap tidak masuk daftar exposed schemas Supabase Data API. Tidak ada grant `USAGE` ke `anon`, `authenticated`, atau `service_role` pada schema tersebut; CI memverifikasi ACL ini.
8. RLS tenant tetap diuji dengan dua tenant, termasuk akses silang, role tidak dikenal, konteks tenant kosong, dan penggunaan connection pool.
9. Migration ledger dan urutan migration diperiksa terhadap database target sebelum perubahan remote berikutnya.

## 5. Keputusan yang tidak diambil

- Tidak memindahkan atau mengubah tabel milik aplikasi lain.
- Tidak mengubah schema `public`, Auth, Storage, Realtime, Vault, atau schema sistem.
- Tidak membuka akses Data API untuk schema `tsrfarm`.
- Tidak menaruh service-role key atau kredensial database pada browser.
- Tidak menerapkan tabel domain, seed katalog, atau data operasional ke Supabase dalam ADR ini.
- Tidak menganggap schema terpisah setara dengan proyek staging terpisah.

## 6. Urutan rollout

1. Implementasikan schema-aware migration, API search path, grants runtime, dan CI pada branch terpisah.
2. Jalankan seluruh migration dari database kosong di CI dan jalankan seluruh smoke/RLS tests.
3. Review diff dan hasil CI; pastikan query serta objek TSRFarm tidak berada di `public`.
4. Uji koneksi backend memakai runtime role terbatas.
5. Setelah bukti CI dan review disetujui, baru rencanakan penerapan migration domain ke proyek `galleryabah` dengan backup/restore plan dan persetujuan operasional terpisah.

## 7. Bukti implementasi dan validasi

- Migration 0001–0010 menetapkan transaction-local `search_path` hanya ke `tsrfarm`.
- Fastify pool menetapkan `search_path=tsrfarm` dan query snapshot offline menggunakan prefix `tsrfarm` secara eksplisit.
- Runtime role provisioning memaksa atribut role least-privilege, termasuk `NOBYPASSRLS`, `NOSUPERUSER`, `NOLOGIN` untuk role induk, dan tanpa `CREATE` pada schema.
- CI memverifikasi schema isolation, ACL Data API, atribut role runtime, dan kepemilikan objek.
- CI database, API PostgreSQL integration, API unit/build, serta browser sync E2E harus lulus pada head PR sebelum status siap review.

## 8. Dokumen operasional

Kontrak koneksi runtime, pemilihan mode koneksi Supabase, provisioning login role, environment API, rollout gates, dan prinsip rollback dirinci dalam [PHASE_6_1_12_RUNTIME_CONNECTION_AND_ROLLOUT.md](./PHASE_6_1_12_RUNTIME_CONNECTION_AND_ROLLOUT.md). Dokumen tersebut bersifat prosedural; tidak membuat role atau credential pada proyek remote.

## 9. Exit criteria

- Semua migration, seed, dan tests berjalan pada schema `tsrfarm`.
- CI membuktikan objek aplikasi lain di `public` tidak berubah.
- Runtime API mengakses schema yang benar dan gagal tertutup jika privilege tidak tersedia.
- Tidak ada grant schema/table untuk role Data API publik.
- Cross-tenant RLS suite lulus.
- Tidak ada perubahan remote selain schema bootstrap yang telah disetujui sebelumnya.

## 10. Verifikasi keamanan dan staging readiness

Bukti CI terbaru, pengujian restricted runtime login, tenant isolation termasuk IDOR/BOLA, serta checklist staging readiness dicatat pada [PHASE_6_1_12_RUNTIME_SECURITY_AND_STAGING_READINESS.md](./PHASE_6_1_12_RUNTIME_SECURITY_AND_STAGING_READINESS.md). Status CI security gate lulus pada commit kode yang tercatat di dokumen tersebut. Status ini tidak memberikan persetujuan merge atau rollout remote.
