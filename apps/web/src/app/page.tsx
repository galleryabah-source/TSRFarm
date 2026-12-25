import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentity } from "@/lib/api/identity";
import { selectTenant, signOut } from "@/app/actions";
import { BrowserSyncPanel } from "@/components/browser-sync-panel";
import { FarmManagement } from "@/components/farm-management";
import { CostingManagementPanel } from "@/components/costing-management-panel";
import { AnalyticsDashboard } from "@/components/analytics-dashboard";

export const dynamic = "force-dynamic";

const navigation = [
  { href: "#command-overview", label: "Dashboard", mark: "⌂" },
  { href: "#farm-gis-workspace", label: "Peta GIS", mark: "⌖" },
  { href: "#farm-structure", label: "Kebun & Lahan", mark: "▧" },
  { href: "#planting-cycles", label: "Budidaya", mark: "♧" },
  { href: "#farm-operations", label: "Care Task", mark: "✓" },
  { href: "#plant-health", label: "Kesehatan Tanaman", mark: "✿" },
  { href: "#cycle-performance", label: "Panen & Produksi", mark: "▤" },
  { href: "#analytics-heading", label: "Analitik & Laporan", mark: "▥" },
  { href: "#plant-encyclopedia", label: "Ensiklopedia Tanaman", mark: "▣" },
  { href: "#device-management", label: "IoT & Monitoring", mark: "⌁" },
  { href: "#costing-heading", label: "Keuangan (Ledger)", mark: "Rp" }
];

export default async function HomePage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const identity = await getIdentity();
  if (!identity) redirect("/login");

  const cookieStore = await cookies();
  const selectedTenantId = cookieStore.get("tsrfarm-tenant")?.value;
  const selected = identity.memberships.find(item => item.tenantId === selectedTenantId) ?? null;
  const { error } = await searchParams;
  const canSeeAnalytics = selected && ["owner", "admin", "farm_manager", "agronomist", "viewer"].includes(selected.role);
  const canSeeFinance = selected && ["owner", "admin", "farm_manager", "agronomist", "viewer"].includes(selected.role);

  return (
    <div className="tsr-app-shell">
      <aside className="tsr-sidebar" aria-label="Navigasi utama TSRFARM">
        <a className="tsr-brand" href="/" aria-label="TSRFARM Smart Tani AI, beranda">
          <span className="tsr-brand-icon" aria-hidden="true">❧</span>
          <span><strong>TSRFARM</strong><small>Smart Tani AI</small></span>
        </a>
        {selected ? (
          <>
            <p className="tsr-nav-caption">MENU UTAMA</p>
            <nav className="tsr-nav">
              {navigation.filter(item =>
                (item.href !== "#analytics-heading" || canSeeAnalytics) &&
                (item.href !== "#costing-heading" || canSeeFinance)
              ).map((item, index) => (
                <a className={index === 0 ? "active" : ""} href={item.href} key={item.href}>
                  <span className="tsr-nav-mark" aria-hidden="true">{item.mark}</span>
                  <span>{item.label}</span>
                </a>
              ))}
            </nav>
            <div className="tsr-sidebar-spacer" />
            <div className="tsr-tenant-card">
              <span className="tsr-tenant-avatar" aria-hidden="true">🌱</span>
              <span><strong>{selected.tenantName}</strong><small>Tenant aktif · {selected.role}</small></span>
            </div>
          </>
        ) : (
          <div className="tsr-sidebar-note">Ruang kerja pertanian Anda</div>
        )}
      </aside>

      <main className="tsr-main">
        <header className="tsr-topbar">
          <div className="tsr-topbar-title">
            <p className="tsr-greeting">Assalamu’alaikum, {identity.user.displayName || "Pengguna TSRFARM"}</p>
            <span>Dashboard Operasional Kebun · TSRFARM</span>
          </div>
          <div className="tsr-topbar-actions">
            <span className="tsr-search-hint" aria-label="Pencarian belum tersedia">⌕ <span>Cari tanaman, lahan, task, atau laporan...</span></span>
            <span className="tsr-role-pill">{selected?.role ?? "Akun"}</span>
            <form action={signOut}><button className="button-quiet tsr-signout" type="submit">Keluar</button></form>
          </div>
        </header>

        {!identity.provisioned ? (
          <section className="workspace tsr-content">
            <div className="empty-state"><h3>Akun belum diprovisikan</h3><p>Autentikasi berhasil, tetapi identitas Anda belum terdaftar pada TSRFARM. Hubungi administrator untuk mengaktifkan akun dan keanggotaan.</p></div>
          </section>
        ) : (
          <div className="tsr-content">
            <section className="tsr-page-intro">
              <div><span className="tsr-eyebrow">SMART TANI AI</span><h1>Dashboard Operasional Kebun</h1><p className="muted">Pantau aktivitas, siklus budidaya, dan kondisi kebun dari satu ruang kerja.</p></div>
            </section>
            {error && <p className="error" role="alert">Tenant tidak valid. Silakan pilih kembali.</p>}
            {identity.memberships.length === 0 ? (
              <section className="workspace"><div className="empty-state"><h3>Belum ada ruang kerja</h3><p>Akun Anda belum memiliki keanggotaan TSRFARM aktif. Hubungi administrator untuk proses provisioning.</p></div></section>
            ) : (
              <>
                {!selected && <section className="workspace tsr-tenant-picker">
                  <h2>Ruang kerja</h2>
                  <p className="muted">Pilih organisasi berdasarkan keanggotaan aktif yang telah diverifikasi server.</p>
                  <form action={selectTenant} className="tenant-form">
                    <label htmlFor="tenantId">Organisasi / tenant</label>
                    <select id="tenantId" name="tenantId" defaultValue="" required>
                      <option value="" disabled>Pilih tenant</option>
                      {identity.memberships.map(item => <option key={item.id} value={item.tenantId}>{item.tenantName} · {item.role}</option>)}
                    </select>
                    <button type="submit">Buka ruang kerja</button>
                  </form>
                </section>}
                {selected && <>
                  <section className="tsr-tenant-context" aria-label="Tenant aktif">
                    <span className="status-dot" /><strong>{selected.tenantName}</strong><span>Ruang kerja aktif · {selected.role}</span>
                    {identity.memberships.length > 1 && <form action={selectTenant} className="tsr-switch-tenant">
                      <label className="sr-only" htmlFor="switchTenant">Ganti tenant</label>
                      <select id="switchTenant" name="tenantId" defaultValue={selected.tenantId} aria-label="Ganti tenant">
                        {identity.memberships.map(item => <option key={item.id} value={item.tenantId}>{item.tenantName}</option>)}
                      </select>
                      <button className="button-quiet" type="submit">Ganti</button>
                    </form>}
                  </section>
                  <BrowserSyncPanel tenantId={selected.tenantId} tenantName={selected.tenantName} />
                  {canSeeAnalytics && <AnalyticsDashboard key={`analytics-${selected.tenantId}`} tenantId={selected.tenantId} />}
                  <FarmManagement key={selected.tenantId} tenantId={selected.tenantId} role={selected.role} />
                  {canSeeFinance && <CostingManagementPanel key={`costing-${selected.tenantId}`} tenantId={selected.tenantId} role={selected.role} />}
                </>}
              </>
            )}
          </div>
        )}
        <footer className="tsr-footer">TSRFARM · Smart Tani AI · Ruang kerja operasional</footer>
      </main>
    </div>
  );
}
