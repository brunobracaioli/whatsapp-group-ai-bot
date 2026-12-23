import Link from 'next/link';
import { getGroup, getMessages } from '@/lib/queries';
import { pageSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

function fmt(ts: string): string {
  return new Date(ts).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export default async function MessagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ jid: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const { jid } = await params;
  const { page: pageParam } = await searchParams;
  const groupJid = decodeURIComponent(jid);
  const page = pageSchema.parse(pageParam ?? '1');

  const [group, pageData] = await Promise.all([getGroup(groupJid), getMessages(groupJid, page)]);
  const base = `/groups/${encodeURIComponent(groupJid)}/messages`;

  return (
    <>
      <p className="small">
        <Link href="/">← Grupos</Link>
      </p>
      <h1>Mensagens · {group?.name ?? groupJid}</h1>
      <div className="notice">
        Conteúdo privado das mensagens do grupo. Acesso restrito a administradores — não compartilhe.
      </div>
      <p className="muted small">
        {pageData.total} mensagens · página {pageData.page}/{pageData.totalPages}
      </p>

      <div className="card" style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th style={{ width: 170 }}>Quando</th>
              <th style={{ width: 160 }}>Quem</th>
              <th>Mensagem</th>
            </tr>
          </thead>
          <tbody>
            {pageData.rows.map((m, i) => (
              <tr key={`${m.message_ts}-${i}`}>
                <td className="small muted">{fmt(m.message_ts)}</td>
                <td>{m.sender_name ?? <span className="muted">—</span>}</td>
                <td className="msg-content">
                  {m.message_type !== 'text' && <span className="badge">{m.message_type}</span>} {m.content}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="row">
        {page > 1 && (
          <Link className="btn" href={`${base}?page=${page - 1}`}>
            ← Mais recentes
          </Link>
        )}
        {page < pageData.totalPages && (
          <Link className="btn" href={`${base}?page=${page + 1}`}>
            Mais antigas →
          </Link>
        )}
      </div>
    </>
  );
}
