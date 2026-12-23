import Link from 'next/link';
import { listGroupsWithStats, type GroupWithStats } from '@/lib/queries';
import { updateGroupApprovalAction } from './actions';

export const dynamic = 'force-dynamic';

function StatusBadge({ status }: { status: string }) {
  const cls = status === 'active' ? 'active' : status === 'pending' ? 'pending' : status === 'rejected' ? 'rejected' : '';
  return <span className={`badge ${cls}`}>{status}</span>;
}

function fmt(ts: string | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

function ApprovalButton({
  groupJid,
  approval,
  label,
  variant,
}: {
  groupJid: string;
  approval: string;
  label: string;
  variant?: 'primary' | 'danger';
}) {
  return (
    <form action={updateGroupApprovalAction}>
      <input type="hidden" name="group_jid" value={groupJid} />
      <input type="hidden" name="approval" value={approval} />
      <button type="submit" className={variant ?? ''}>
        {label}
      </button>
    </form>
  );
}

function Actions({ g }: { g: GroupWithStats }) {
  return (
    <div className="row">
      {g.status !== 'active' && (
        <ApprovalButton groupJid={g.group_jid} approval="active" label="Aprovar / Ativar" variant="primary" />
      )}
      {g.enabled && (
        <ApprovalButton groupJid={g.group_jid} approval="disabled" label="Pausar" />
      )}
      {g.status !== 'rejected' && (
        <ApprovalButton groupJid={g.group_jid} approval="rejected" label="Rejeitar" variant="danger" />
      )}
    </div>
  );
}

export default async function GroupsPage() {
  const groups = await listGroupsWithStats();

  return (
    <>
      <h1>Grupos</h1>
      <p className="muted small">
        {groups.length} grupo(s). Mudanças aqui valem para o bot em até ~60s (cache de configuração).
      </p>

      {groups.length === 0 ? (
        <div className="card muted">Nenhum grupo ainda. Adicione o bot a um grupo para ele aparecer aqui (pendente).</div>
      ) : (
        <div className="card" style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Grupo</th>
                <th>Status</th>
                <th>IA</th>
                <th>Persona</th>
                <th>Msgs</th>
                <th>Última atividade</th>
                <th>Ações</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const jid = encodeURIComponent(g.group_jid);
                return (
                  <tr key={g.group_jid}>
                    <td>
                      <div>{g.name ?? <span className="muted">(sem nome)</span>}</div>
                      <div className="muted small">{g.group_jid}</div>
                    </td>
                    <td>
                      <StatusBadge status={g.status} />
                    </td>
                    <td>{g.ai_enabled ? 'on' : 'off'}</td>
                    <td>{g.custom_instructions ? <span className="badge active">custom</span> : <span className="muted small">padrão</span>}</td>
                    <td>{g.message_count}</td>
                    <td className="small">{fmt(g.last_activity)}</td>
                    <td>
                      <Actions g={g} />
                    </td>
                    <td className="small">
                      <div>
                        <Link href={`/groups/${jid}/summaries`}>Resumos</Link>
                      </div>
                      <div>
                        <Link href={`/groups/${jid}/messages`}>Mensagens</Link>
                      </div>
                      <div>
                        <Link href={`/prompt?group=${jid}`}>Persona</Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
