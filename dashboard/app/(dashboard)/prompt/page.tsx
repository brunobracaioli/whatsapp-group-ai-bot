import Link from 'next/link';
import { getGlobalPersona, getGroup, listGroups } from '@/lib/queries';
import { DEFAULT_PERSONA, LOCKED_PROMPT_RULES, PERSONA_MAX_CHARS } from '@/lib/constants';
import { saveGlobalPersonaAction, saveGroupPersonaAction } from './actions';

export const dynamic = 'force-dynamic';

function PersonaEditor({
  action,
  hiddenJid,
  value,
  placeholder,
  title,
  hint,
}: {
  action: (formData: FormData) => Promise<void>;
  hiddenJid?: string;
  value: string;
  placeholder: string;
  title: string;
  hint: string;
}) {
  return (
    <form action={action} className="card">
      <h2 style={{ marginTop: 0 }}>{title}</h2>
      <p className="muted small">{hint}</p>
      {hiddenJid && <input type="hidden" name="group_jid" value={hiddenJid} />}
      <textarea
        name="persona"
        defaultValue={value}
        placeholder={placeholder}
        maxLength={PERSONA_MAX_CHARS}
      />
      <div className="row" style={{ marginTop: 10 }}>
        <button type="submit" className="primary">
          Salvar
        </button>
        <span className="muted small">
          Em branco = volta para o padrão. Máx. {PERSONA_MAX_CHARS} caracteres. Vale em até ~60s.
        </span>
      </div>
    </form>
  );
}

export default async function PromptPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string }>;
}) {
  const { group: groupParam } = await searchParams;
  const groupJid = groupParam ? decodeURIComponent(groupParam) : null;

  const [globalPersona, groups] = await Promise.all([getGlobalPersona(), listGroups()]);
  const group = groupJid ? await getGroup(groupJid) : null;

  return (
    <>
      <h1>System prompt</h1>
      <p className="muted small">
        Você edita só a <strong>persona</strong> (quem o bot é e o tom). As regras de segurança e
        de uso de ferramentas ficam fixas no código e são sempre anexadas — não dá para removê-las
        por aqui.
      </p>

      <PersonaEditor
        action={saveGlobalPersonaAction}
        value={globalPersona ?? ''}
        placeholder={DEFAULT_PERSONA}
        title="Persona global (padrão para todos os grupos)"
        hint="Aplica-se a todos os grupos que não têm uma persona própria."
      />

      {group ? (
        <PersonaEditor
          action={saveGroupPersonaAction}
          hiddenJid={group.group_jid}
          value={group.custom_instructions ?? ''}
          placeholder={globalPersona ?? DEFAULT_PERSONA}
          title={`Persona do grupo: ${group.name ?? group.group_jid}`}
          hint="Sobrescreve a persona global só para este grupo. Em branco usa a global."
        />
      ) : (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Persona por grupo</h2>
          <p className="muted small">Escolha um grupo para editar a persona específica dele:</p>
          <div className="row">
            {groups.length === 0 && <span className="muted">Nenhum grupo.</span>}
            {groups.map((g) => (
              <Link key={g.group_jid} className="btn" href={`/prompt?group=${encodeURIComponent(g.group_jid)}`}>
                {g.name ?? g.group_jid}
                {g.custom_instructions ? ' • custom' : ''}
              </Link>
            ))}
          </div>
        </div>
      )}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Regras fixas (somente leitura)</h2>
        <p className="muted small">
          Sempre anexadas após a persona. Mantêm a defesa contra prompt-injection e as instruções
          das ferramentas alinhadas com o código.
        </p>
        <pre className="locked">{LOCKED_PROMPT_RULES}</pre>
      </div>

      <p className="small">
        <Link href="/">← Voltar para grupos</Link>
      </p>
    </>
  );
}
