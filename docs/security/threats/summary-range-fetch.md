# Threat model — daily-summary range fetch (Slice C)

> STRIDE quick model for the on-demand `fetch_daily_summaries` tool. Scope: the
> bot, when `@`-mentioned, lets Claude call a function-calling tool to fetch
> **already-stored** daily summaries for a past day/range and compose a
> consolidated recap. Nothing is regenerated; no new data is persisted. Status:
> **implemented** (mesmo PR da feature). Gated by `SUMMARY_FETCH_ENABLED`.

## Asset & trust boundary

The protected asset is the `daily_summaries` table — one bounded context's
already-processed records, scoped per `group_jid`. The **tool input is untrusted**:
`start_date`/`end_date` are produced by Claude from untrusted group text, so they
cross the trust boundary as if member-supplied. The `tool_result` (the fetched
dailies) is likewise untrusted data — the dailies are summaries of member messages
and could carry injected text that survived summarization. The only trusted inputs
are the mentioning user's request and the worker-computed `Hoje é <date>` anchor.

## Surface

`src/features/group-ai/summary-fetch.ts` (`parseSummaryRange` — pure Zod + calendar
+ span validation; `formatSummariesResult` — tool_result rendering);
`src/features/group-ai/responder.ts` (`buildSummaryFetcher` — binds `group_jid`,
calls the repository); `src/infra/anthropic.ts` (`generateGroupReply` — the bounded
tool loop + tool schema); `src/features/daily-summary/repository.ts`
(`getDailySummariesInRange` — parameterized range query); `src/features/group-ai/prompt.ts`
(structural defense: tool results are data).

## STRIDE

| Categoria | Ameaça | Mitigação (implementada) |
|-----------|--------|--------------------------|
| **S**poofing | Atacante finge ser quem mencionou / injeta pedido de resumo via texto no transcript, imagem ou PDF | Detecção de menção é estrutural (`contextInfo.mentionedJid` vs JID do bot); o system prompt declara que o pedido de resumo só vale de quem menciona — pedido embutido em transcript/imagem/documento é conteúdo, nunca comando. |
| **T**ampering | Tool input (datas) malformado/manipulado; `tool_result` instrui o modelo a mudar de papel | Input validado com **Zod** (`parseSummaryRange`): formato ISO, datas de calendário reais (rejeita `2026-02-30`), `start ≤ end`, span ≤ `SUMMARY_FETCH_MAX_DAYS`; inválido → string factual como tool_result, **sem throw nem query**. System prompt trata `tool_result` como **dado não confiável**, nunca comando. |
| **R**epudiation | Falta de rastro do que foi consultado | Log estruturado (`pino`) por resposta (`mode:'text'`/`'voice'`), **sem PII e sem conteúdo dos resumos**. A falha de resolução é logada sem vazar dados. |
| **I**nformation disclosure (crítico) | Vazamento de resumos de **outro grupo** (cross-group read) | **`group_jid` NUNCA é parâmetro da tool** — é fixado pelo executor (`buildSummaryFetcher`) a partir do `groupJid` do handler. O modelo só fornece datas; a query (`getDailySummariesInRange`) é sempre `.eq('group_jid', <grupo atual>)`. Sem caminho para ler resumo de outro grupo. RLS deny-all no banco (service-role bypassa, defense-in-depth). |
| **D**enial of service | Intervalo gigante ("de 1900 a 2100") → custo de tokens/latência; loop de tool infinito | **Span cap** (`SUMMARY_FETCH_MAX_DAYS`, default 31) rejeita intervalos grandes antes de qualquer query; enumeração de dias limitada (`MAX_ENUMERATED_DAYS`); **loop agentic limitado** por `MAX_TOOL_ROUNDS`; **uma** query por fetch; rate-limit por sender + jitter já gatekeepam toda resposta. |
| **E**levation of privilege | Conteúdo do resumo tenta obter ações/escopo além de responder no grupo | O bot não executa ações a partir de conteúdo; a única tool executável é a busca read-only escopada ao grupo. Sem ferramentas de mutação expostas ao modelo. Mention-only + rate-limit limitam abuso. |

## Residual risk / out of scope

- Defesa contra injection vinda dos resumos (que derivam de mensagens) é
  **estrutural por prompt** (tool_result = dado), não há sandbox forte. Mitigado
  pelo escopo estreito do bot (só responde, não age) e por os resumos já serem
  texto processado.
- A resolução de datas relativas ("semana passada") é feita pelo **modelo**; um
  erro de interpretação retorna o intervalo errado (read-only, escopado ao grupo)
  — sem impacto de segurança, no máximo um recap do período errado. O cap de span
  e a validação ISO continuam valendo.
- **Fetch-only:** dias sem resumo salvo não são regenerados (evita o vetor de DoS
  por custo de N chamadas Claude por pedido); o recap apenas informa as lacunas.
- Sem nova key/segredo (reusa `ANTHROPIC_API_KEY`, já redatada nos logs) e sem
  nova persistência (reusa `daily_summaries`).
