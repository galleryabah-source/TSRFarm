import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentity } from "@/lib/api/identity";
import { selectTenant, signOut } from "@/app/actions";
import { BrowserSyncPanel } from "@/components/browser-sync-panel";
import { FarmManagement } from "@/components/farm-management";
import { CropEncyclopedia } from "@/components/crop-encyclopedia";
import { DeviceManagement } from "@/components/device-management";
import { AnalyticsDashboard } from "@/components/analytics-dashboard";

export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const identity = await getIdentity();
  if (!identity) redirect("/login");
  const cookieStore = await cookies();
  const selectedTenantId = cookieStore.get("tsrfarm-tenant")?.value;
  const selected = identity.memberships.find(item => item.tenantId === selectedTenantId) ?? null;
  const { error } = await searchParams;

  return (
    <main className="app-page app-shell-page">
      <aside className="app-sidebar" aria-label="Navigasi utama TSRFarm">
        <a className="sidebar-brand" href="/" aria-label="TSRFarm beranda">
          <span className="sidebar-brand-mark">T</span>
          <span><strong>TSRFARM</strong><small>SMART TANI AI</small></span>
        </a>
        <div className="sidebar-workspace">
          <span className="sidebar-label">RUANG KERJA</span>
          <strong>{selected?.tenantName ?? "Pilih organisasi"}</strong>
          <small>{selected ? "Akses " + selected.role.replaceAll("_", " ") : "Tenant belum dipilih"}</small>
        </div>
        <nav className="sidebar-nav">
          <span className="sidebar-label">ANALITIK</span>
          <a href="#analytics-heading" className="sidebar-link"><span aria-hidden="true">▤</span> Statistik &amp; analitik</a>
          <span className="sidebar-label">OPERASIONAL</span>
          <a href="#farm-heading" className="sidebar-link active"><span aria-hidden="true">⌂</span> Ringkasan kebun</a>
          <a href="#farm-cycle" className="sidebar-link"><span aria-hidden="true">▦</span> Siklus tanam</a>
          <a href="#observation-summary" className="sidebar-link"><span aria-hidden="true">◎</span> Observasi tanaman</a>
          <a href="#operations-heading" className="sidebar-link"><span aria-hidden="true">✓</span> Tugas &amp; perlakuan</a>
        </nav>
        <div className="sidebar-note"><span className="status-dot" /><span><strong>Data terproteksi</strong><small>Tenant-scoped API access</small></span></div>
        <div className="sidebar-bottom">
          <span className="sidebar-avatar">{(identity.user.displayName ?? "U").slice(0, 1).toUpperCase()}</span>
          <span><strong>{identity.user.displayName ?? "Pengguna TSRFarm"}</strong><small>{selected?.role ?? "Akun"}</small></span>
        </div>
      </aside>
      <div className="app-content">
        <header className="topbar app-topbar">
          <div><span className="topbar-kicker">FARM MANAGEMENT PLATFORM</span><strong>Dashboard operasional</strong></div>
          <div className="topbar-actions">
            {identity.memberships.length > 1 && <form action={selectTenant} className="tenant-switcher">
              <label className="sr-only" htmlFor="tenantId">Pilih tenant</label>
              <select id="tenantId" name="tenantId" defaultValue={selected?.tenantId ?? ""} required>
                <option value="" disabled>Pilih tenant</option>
                {identity.memberships.map(item => <option key={item.id} value={item.tenantId}>{item.tenantName} · {item.role}</option>)}
              </select>
              <button type="submit" className="button-quiet">Ganti</button>
            </form>}
            <form action={signOut}><button className="button-quiet" type="submit">Keluar</button></form>
          </div>
        </header>
        <section className="welcome app-welcome">
          <div><p className="eyebrow">SMART TANI AI · WORKSPACE</p>
            <h1>Selamat datang{identity.user.displayName ? ", " + identity.user.displayName : ""}</h1>
            <p className="muted">Kelola kebun, pantau siklus tanaman, dan kendalikan aktivitas budidaya dari satu ruang kerja.</p>
          </div>
          <div className="welcome-date"><span>WAKTU OPERASIONAL</span><strong>Asia/Jakarta</strong><small>Zona waktu pencatatan</small></div>
        </section>
        {!identity.provisioned ? (
          <section className="workspace"><div className="empty-state"><h3>Akun belum diprovisikan</h3><p>Autentikasi berhasil, tetapi identitas Anda belum terdaftar pada TSRFarm. Hubungi administrator untuk mengaktifkan akun dan keanggotaan.</p></div></section>
        ) : <section className="workspace app-workspace">
          <div className="workspace-heading"><div><span className="eyebrow">TENANT WORKSPACE</span><h2>Ruang kerja pertanian</h2><p className="muted">Data ditampilkan sesuai tenant dan hak akses yang diverifikasi server.</p></div></div>
          {error && <p className="error" role="alert">Tenant tidak valid. Silakan pilih kembali.</p>}
          {identity.memberships.length === 0 ? (
            <div className="empty-state"><h3>Belum ada ruang kerja</h3><p>Akun Anda belum memiliki keanggotaan TSRFarm aktif. Hubungi administrator untuk proses provisioning.</p></div>
          ) : !selected ? (
            <form action={selectTenant} className="tenant-form">
              <label htmlFor="tenantId">Organisasi / tenant</label>
              <select id="tenantId" name="tenantId" defaultValue="" required>
                <option value="" disabled>Pilih tenant</option>
                {identity.memberships.map(item => <option key={item.id} value={item.tenantId}>{item.tenantName} · {item.role}</option>)}
              </select>
              <button type="submit">Buka ruang kerja</button>
            </form>
          ) : (
            <>
              <div className="selected-tenant"><span className="status-dot" /><div><strong>{selected.tenantName}</strong><p className="muted">Akses aktif sebagai {selected.role.replaceAll("_", " ")}</p></div></div>
              <BrowserSyncPanel tenantId={selected.tenantId} tenantName={selected.tenantName} />
              {["owner","admin","farm_manager","agronomist","viewer"].includes(selected.role) && <AnalyticsDashboard key={selected.tenantId} tenantId={selected.tenantId} />}
              <FarmManagement key={selected.tenantId} tenantId={selected.tenantId} role={selected.role} />
              <CropEncyclopedia />
              <DeviceManagement tenantId={selected.tenantId} role={selected.role} />
            </>
          )}
        </section>}
        <footer>TSRFarm · Smart Tani AI · Operational workspace</footer>
      </div>
    </main>
  );
}
