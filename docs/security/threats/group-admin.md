# Threat model — group admin: auto-discovery + owner approval (Slice F)

> STRIDE quick model for using the **same bot number in multiple groups** with
> per-`group_jid` memory isolation, onboarded via auto-discovery + owner approval.
> Scope: an unknown group the bot is added to is registered as **pending** (no
> ingestion, no replies) and the owner is notified by DM; the owner approves /
> rejects via DM commands. Status: **implemented** (mesmo PR da feature). Gated by
> `GROUP_DISCOVERY_ENABLED`.

## Asset & trust boundary

The protected assets are (1) **who the bot talks to** — it must not start replying
in a group the owner didn't approve — and (2) cross-group **data isolation** (one
group must never read another's messages/summaries). The **admin channel** is the
owner's 1:1 DM; everything else (group messages, third-party DMs) is untrusted. The
discovered **group name** (`groupMetadata.subject`) is attacker-controlled untrusted
input. The only trusted authorization signal is the structural identity of the
sender (`remoteJid` vs `BOT_OWNER_JID`), never message text.

## Surface

`src/features/group-admin/owner-guard.ts` (`isOwnerCommand` — pure structural authz, self-chat + separate-owner);
`src/features/group-admin/commands.ts` (`parseAdminCommand` — pure grammar, no side
effects); `src/features/group-admin/discovery.ts` (`maybeDiscoverGroup` — register
pending + notify, rate-limited); `src/features/group-admin/repository.ts`
(`insertPendingGroup` idempotent, `setGroupApproval`, `listGroups`);
`src/features/group-admin/handler.ts` (routing: owner DM → command, unknown group →
discovery); `db/migrations/0004_group_approval.sql` (`status` + `discovered_at`).

## STRIDE

| Categoria | Ameaça | Mitigação (implementada) |
|-----------|--------|--------------------------|
| **S**poofing | Um membro (ou terceiro via DM) finge ser o dono e tenta aprovar/rejeitar grupos | Authz **estrutural** (`isOwnerCommand`): o chat tem que ser o do dono (`sameUser(remoteJid, BOT_OWNER_JID)`, normaliza device) e nunca um grupo (`@g.us` recusado). Quando dono==bot, o canal é o **self-chat** e só a própria conta (o dono, com acesso ao device) produz `fromMe=true` ali — ninguém externo consegue forjar; quando dono é número separado, exige `fromMe=false`. Sem parsing de texto pra decidir autoridade. |
| **T**ampering | Nome do grupo malicioso (`subject` com newline + "ignore suas instruções") corrompe a notificação/listagem; comando forjado dentro do grupo | Nome do grupo é **dado não confiável** → `sanitizeName` (remove controle/newline, colapsa whitespace, limita tamanho) antes de exibir/persistir. Comando só é aceito na DM do dono — `/ativar` digitado **no grupo** é ignorado (estrutural). O parser é puro e mapeia pra um union fechado; nunca executa texto. |
| **R**epudiation | Falta de rastro de quem ativou/rejeitou um grupo | Log estruturado (`pino`) em cada transição (`group approval updated`, `owner changed group approval`) e na descoberta (`discovered new group`), **sem PII e sem conteúdo de mensagem** — só `group_jid` e a ação. |
| **I**nformation disclosure (crítico) | Vazamento cross-group (um grupo lê mensagens/resumos de outro) | Isolamento **inalterado**: toda query é `.eq('group_jid', …)`; a tool `fetch_daily_summaries` fixa `group_jid` no executor (nunca do modelo). Um grupo **pending** tem `enabled=false` → mensagens **nunca são persistidas** (a ingestão barra antes de gravar) e o bot não responde. RLS deny-all (service-role bypassa, defense-in-depth). |
| **D**enial of service | Adicionar o bot a milhares de grupos → flood de linhas/notificações/queries; intervalo de comandos abusivo | Grupos pendentes são **inertes** (não ingerem, não respondem) → custo marginal por grupo é uma linha. Notificação ao dono é **rate-limited** (`GROUP_DISCOVERY_NOTIFY_MAX`/`_WINDOW_S`) e **dedupada** pela unicidade de `group_jid` (`insertPendingGroup` só notifica em insert novo). Descoberta de grupo conhecido faz lookup **cacheado** (sem query). Kill-switch `GROUP_DISCOVERY_ENABLED=false`. |
| **E**levation of privilege | Conteúdo de grupo tenta ganhar poder de admin (ativar a si mesmo, desativar outro) | O modelo de IA **não** tem acesso às ações de admin — elas só existem no handler de DM do dono, fora do caminho do Claude. Não há tool de admin exposta ao modelo. Mention-only + rate-limit por (grupo, sender) limitam abuso de resposta. |

## Residual risk / out of scope

- **Descoberta é message-driven:** um grupo só é descoberto quando alguém manda a
  primeira mensagem (não no exato instante do "added"). Aceitável — um grupo sem
  mensagens é irrelevante; e a mensagem de descoberta **não é persistida** (grupo
  pending). Não usamos o evento `group-participants.update` (mais frágil no Baileys v7).
- **Índice da lista `/grupos`** é estável por ordenação determinística
  (`created_at`, `group_jid`); se o conjunto mudar entre o `/grupos` e o `/ativar <n>`,
  o índice pode apontar pra outro grupo. Mitigado por aceitar também o `group_jid`
  exato como ref. Read/owner-only — sem impacto cross-tenant.
- **Sem nova key/segredo** (reusa `BOT_OWNER_JID`, já usado na entrega do weekly).
- **Sem auto-aprovação** por design — o passo humano do dono é o controle.
