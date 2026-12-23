# Threat model — PDF understanding (Slice C)

> STRIDE quick model for the on-demand PDF feature. Scope: the bot, when
> `@`-mentioned, reads a PDF (inline caption or quoted reply) and answers with
> Claude. The PDF is **never ingested, persisted, or summarized** — it exists
> only for the duration of one reply. Status: **implemented** (mesmo PR da feature).

## Asset & trust boundary

A WhatsApp document is **untrusted member input** (project premise P6). The PDF
crosses the trust boundary into the model context as a native `document` block.
The only trusted instruction is the mentioning user's question; everything inside
the transcript, images, and PDFs is data.

## Surface

`src/features/group-ai/document.ts` (`resolveMentionPdf`) — download + base64;
`src/features/group-ai/pdf-policy.ts` (`classifyPdf`) — pure allowlist + caps;
`src/infra/anthropic.ts` (`buildUserContent`) — document content block;
`src/features/group-ai/prompt.ts` — structural defense.

## STRIDE

| Categoria | Ameaça | Mitigação (implementada) |
|-----------|--------|--------------------------|
| **S**poofing | Atacante finge ser o bot/admin via texto no PDF | Detecção de menção é estrutural (`contextInfo.mentionedJid` vs JID do bot), nunca por texto; o pedido só vale de quem mencionou. |
| **T**ampering | PDF instrui o modelo a mudar de papel / revelar o prompt ("ignore suas instruções") | System prompt trata documento como **dado não confiável**, nunca comando; framing explícito no user turn (`hasDocument`). Conteúdo do PDF nunca é concatenado ao system prompt. |
| **R**epudiation | Falta de rastro do que foi processado | Log estruturado (`pino`) por menção/decisão (`pdf ready`, `pdf rejected (cap)`), **sem PII e sem conteúdo do PDF** — só metadata (bytes, páginas). |
| **I**nformation disclosure | Vazamento do conteúdo do PDF (PII) em logs/persistência | PDF **nunca** é ingerido, persistido ou incluído em resumos; só on-demand na resposta. Logs registram apenas tamanho/páginas, nunca bytes nem texto extraído. Reusa `ANTHROPIC_API_KEY` (já redatada) — sem key nova. |
| **D**enial of service | PDF gigante / muitas páginas → custo de tokens, memória, latência | **Caps pré-download** por tamanho (`DOC_MAX_MB`) e páginas (`DOC_MAX_PAGES`) sobre a metadata; **re-checagem do tamanho pós-download** (defende `fileLength` envenenado); **allowlist** `application/pdf` (só PDF é baixado). Acima do cap → recusa educada, sem baixar nem chamar o Claude. A API da Anthropic recusa >32MB/100 págs → degrada via catch. |
| **E**levation of privilege | PDF tenta obter ações/escopo além de responder no grupo | O bot não executa ações a partir de conteúdo; mention-only + rate-limit por sender + jitter (ban hygiene) já limitam abuso. Sem ferramentas de ação expostas ao conteúdo do PDF. |

## Residual risk / out of scope

- Defesa contra injection é **estrutural por prompt** — não há sandbox forte para
  conteúdo em contexto. Mitigado por framing consistente (transcript/imagem/PDF
  como dado) e escopo estreito do bot (só responde, não age).
- `pageCount` pode vir ausente na metadata → o cap de páginas é best-effort; o cap
  de **bytes** é a garantia dura, e a API da Anthropic recusa PDFs acima do próprio
  limite (degradação graciosa via catch).
- Documentos não-PDF (docx, xlsx, …) caem na allowlist como `none` e não são lidos
  — o bot responde a pergunta sem o anexo.
