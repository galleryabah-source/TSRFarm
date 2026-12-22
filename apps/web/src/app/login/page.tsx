import { signIn } from "@/app/actions";

export default async function LoginPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="brand-mark">TSR</div>
        <p className="eyebrow">SMART AGRICULTURE PLATFORM</p>
        <h1>Masuk ke TSRFarm</h1>
        <p className="muted">Kelola lahan, siklus tanam, dan monitoring pertanian dalam satu platform.</p>
        {error && <p className="error" role="alert">Login gagal. Periksa email dan kata sandi Anda.</p>}
        <form action={signIn} className="form-stack">
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="email" required />
          <label htmlFor="password">Kata sandi</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />
          <button type="submit">Masuk</button>
        </form>
        <p className="fine-print">Akun harus telah diprovisikan dan memiliki keanggotaan TSRFarm yang aktif.</p>
      </section>
    </main>
  );
}