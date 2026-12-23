import Link from 'next/link';
import { getDailySummaries, getGroup, getWeeklySummaries } from '@/lib/queries';

export const dynamic = 'force-dynamic';

export default async function SummariesPage({ params }: { params: Promise<{ jid: string }> }) {
  const { jid } = await params;
  const groupJid = decodeURIComponent(jid);
  const [group, daily, weekly] = await Promise.all([
    getGroup(groupJid),
    getDailySummaries(groupJid),
    getWeeklySummaries(groupJid),
  ]);

  return (
    <>
      <p className="small">
        <Link href="/">← Grupos</Link>
      </p>
      <h1>Resumos · {group?.name ?? groupJid}</h1>

      <h2>Semanais ({weekly.length})</h2>
      {weekly.length === 0 ? (
        <div className="card muted">Nenhum resumo semanal ainda.</div>
      ) : (
        weekly.map((w) => (
          <div className="card" key={w.week_start}>
            <div className="muted small">
              {w.week_start} → {w.week_end} {w.model ? `· ${w.model}` : ''}
            </div>
            <div className="msg-content">{w.content}</div>
          </div>
        ))
      )}

      <h2>Diários ({daily.length})</h2>
      {daily.length === 0 ? (
        <div className="card muted">Nenhum resumo diário ainda.</div>
      ) : (
        daily.map((d) => (
          <div className="card" key={d.summary_date}>
            <div className="muted small">
              {d.summary_date} {d.msg_count != null ? `· ${d.msg_count} msgs` : ''}{' '}
              {d.model ? `· ${d.model}` : ''}
            </div>
            <div className="msg-content">{d.content}</div>
          </div>
        ))
      )}
    </>
  );
}
