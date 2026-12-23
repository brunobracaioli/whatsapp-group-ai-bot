import Link from 'next/link';
import { requireAdmin } from '@/lib/auth';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  return (
    <>
      <header className="topbar">
        <div className="inner">
          <span className="brand">WhatsApp Group Bot</span>
          <nav>
            <Link href="/">Grupos</Link>
            <Link href="/prompt">System prompt</Link>
          </nav>
          <span className="spacer" />
          <span className="who">{admin.email}</span>
          <form action="/auth/signout" method="post">
            <button type="submit">Sair</button>
          </form>
        </div>
      </header>
      <main className="container">{children}</main>
    </>
  );
}
