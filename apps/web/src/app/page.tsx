import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getIdentity } from "@/lib/api/identity";
import { selectTenant, signOut } from "@/app/actions";
import { BrowserSyncPanel } from "@/components/browser-sync-panel";
import { FarmManagement } from "@/components/farm-management";
import { CostingManagementPanel } from "@/components/costing-management-panel";
import { AnalyticsDashboard } from "@/components/analytics-dashboard";

export const dynamic = "force-dynamic";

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

  return (
    <main className="app-page">
      <header className="topbar">
        <a className="wordmark" href="/">TSRFarm<span>.</span></a>
        <form action={signOut}><button className="button-quiet" type="submit">Keluar</button></form>
      </header>
      <section className="welcome">
        <p className="eyebrow">SMART TANI AI</p>
        <h1>Selamat datang{identity.user.displayName ? `, ${identity.user.displayName}` : ""}</h1>
        <p className="muted">Pilih ruang kerja organisasi untuk melanjutkan aktivitas pertanian.</p>
      </section>
      {!identity.provisioned ? (
        <section className="workspace"><div className="empty-state"><h3>Akun belum diprovisikan</h3><p>Autentikasi berhasil, tetapi identitas Anda belum terdaftar pada TSRFarm. Hubungi administrator untuk mengaktifkan akun dan keanggotaan.</p></div></section>
      ) : <section className="workspace">
        <div>
          <h2>Ruang kerja</h2>
          <p className="muted">Keanggotaan dimuat dari API setelah token diverifikasi oleh server.</p>
        </div>
        {error && <p className="error" role="alert">Tenant tidak valid. Silakan pilih kembali.</p>}
        {identity.memberships.length === 0 ? (
          <div className="empty-state"><h3>Belum ada ruang kerja</h3><p>Akun Anda belum memiliki keanggotaan TSRFarm aktif. Hubungi administrator untuk proses provisioning.</p></div>
        ) : (
          <form action={selectTenant} className="tenant-form">
            <label htmlFor="tenantId">Organisasi / tenant</label>
            <select id="tenantId" name="tenantId" defaultValue={selected?.tenantId ?? ""} required>
              <option value="" disabled>Pilih tenant</option>
              {identity.memberships.map(item => (
                <option key={item.id} value={item.tenantId}>{item.tenantName} · {item.role}</option>
              ))}
            </select>
            <button type="submit">Buka ruang kerja</button>
          </form>
        )}
        {selected && (
          <>
            <div className="selected-tenant">
              <span className="status-dot" />
              <div><strong>{selected.tenantName}</strong><p className="muted">Akses aktif sebagai {selected.role}</p></div>
            </div>
            <BrowserSyncPanel tenantId={selected.tenantId} tenantName={selected.tenantName} />
            {["owner","admin","farm_manager","agronomist","viewer"].includes(selected.role) && <AnalyticsDashboard key={`analytics-${selected.tenantId}`} tenantId={selected.tenantId} />}
            <FarmManagement key={selected.tenantId} tenantId={selected.tenantId} role={selected.role} />
            {["owner", "admin", "farm_manager", "agronomist", "viewer"].includes(selected.role) && <CostingManagementPanel key={`costing-${selected.tenantId}`} tenantId={selected.tenantId} role={selected.role} />}
          </>
        )}
      </section>}
      <footer>TSRFarm · Farm Management UI · Phase 6.1.11</footer>
    </main>
  );
}
