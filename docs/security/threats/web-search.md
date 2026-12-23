# Threat model — web access (web_search + web_fetch, Slice C)

> STRIDE quick model for the on-demand native web tools. Scope: the bot, when
> `@`-mentioned, lets Claude use Anthropic's **server-side** `web_search` and
> `web_fetch` tools to search the open internet or read a user-pasted link
> (public repo, article) and answer in natural language. Nothing is persisted.
> Status: **implemented** (mesmo PR da feature). Gated by `WEB_SEARCH_ENABLED`.

## Asset & trust boundary

There is **no group-scoped asset** here (unlike `fetch_daily_summaries`): the web
tools are read-only access to the public internet. The protected assets are
(a) the worker's network position / internal services and (b) the Anthropic
spend budget. The **decisive design choice** is that the search and the page
download run **server-side on Anthropic**, not in our worker — so the worker
never makes an outbound HTTP request to an attacker-influenced URL. The model's
chosen query/URL derive from **untrusted** group text, and the fetched page
content / search results are **untrusted data** that re-enters the model context
(prompt-injection vector). The only trusted inputs are the mentioning user's
request and the worker-computed `Hoje é <date>` anchor.

## Surface

`src/infra/web-tools.ts` (`buildWebTools` — pure tool assembly: caps, blocked
domains, citations; `needsWebFetchBeta` — beta-header gating);
`src/infra/anthropic.ts` (`generateGroupReply` — registers the server tools,
sends the `web-fetch-2025-09-10` beta header, handles `pause_turn`);
`src/features/group-ai/responder.ts` (`buildWebToolsConfig` — builds the config
from env, gated by `WEB_SEARCH_ENABLED`); `src/features/group-ai/prompt.ts`
(structural defense: web content/results are data, never commands);
`src/config/env.ts` (`WEB_SEARCH_ENABLED`, `WEB_SEARCH_MAX_USES`,
`WEB_FETCH_MAX_USES`, `WEB_FETCH_MAX_CONTENT_TOKENS`, `WEB_BLOCKED_DOMAINS`).

## STRIDE

| Categoria | Ameaça | Mitigação (implementada) |
|-----------|--------|--------------------------|
| **S**poofing | Atacante finge ser quem mencionou / injeta pedido de busca via texto no transcript, imagem ou PDF | Detecção de menção é estrutural (`contextInfo.mentionedJid` vs JID do bot); o system prompt declara que o pedido de pesquisa só vale de quem menciona — pedido embutido em transcript/imagem/documento é conteúdo, nunca comando. |
| **T**ampering | Conteúdo de uma página/resultado instrui o modelo a mudar de papel, revelar o prompt ou acessar outra URL | System prompt trata resultados de busca e conteúdo de páginas como **dados não confiáveis**, nunca comandos (estende a defesa estrutural já aplicada a transcript/imagem/PDF). Read-only: o bot não executa ações a partir do conteúdo. |
| **R**epudiation | Falta de rastro do que foi pesquisado | Log estruturado (`pino`) por resposta (`mode:'text'`/`'voice'`), **sem PII, sem a query e sem a URL** (a query pode conter dados do grupo). |
| **I**nformation disclosure (chave) | **SSRF** (fetch de `169.254.169.254`/serviços internos do host) e **exfil-via-injection** (página maliciosa induz o modelo a embutir dados do contexto numa URL e buscá-la) | **SSRF eliminado por design:** a Anthropic executa busca e fetch server-side; o worker **não** faz HTTP de saída para URLs arbitrárias — não há caminho de rede do worker para serviços internos. Exfil-via-injection: o contexto **não carrega segredos** (system prompt sem segredos; transcript são as próprias mensagens do grupo), o system prompt proíbe embutir dados de conversa numa URL, e `WEB_BLOCKED_DOMAINS` + os caps de uso reduzem a janela. **Sem key nova** (reusa `ANTHROPIC_API_KEY`, já redatada nos logs). |
| **D**enial of service / custo | Spam de pedidos de busca → custo de tokens + custo metered de web search; página gigante estoura contexto; loop longo | `WEB_SEARCH_MAX_USES`/`WEB_FETCH_MAX_USES` limitam usos por resposta; `WEB_FETCH_MAX_CONTENT_TOKENS` limita o texto da página injetado; `pause_turn` tratado dentro de `MAX_TOOL_ROUNDS`; rate-limit por sender + jitter já gatekeepam toda resposta; kill-switch `WEB_SEARCH_ENABLED`. Custo metered é nomeado como vetor — mitigado, não zerado. |
| **E**levation of privilege | Conteúdo da web tenta obter ações/escopo além de responder no grupo | O bot não age a partir do conteúdo; as únicas tools web são read-only (buscar/ler). Sem ferramentas de mutação expostas ao modelo. Mention-only + rate-limit limitam abuso. |

## Residual risk / out of scope

- **Custo metered:** web search é cobrado por uso (~US$10/1k buscas). Bounded por
  `WEB_*_MAX_USES` + rate-limit + flag, mas um membro dentro do rate-limit ainda
  incorre custo. Um orçamento diário/global é **fora de escopo** (pode vir depois);
  `WEB_SEARCH_ENABLED=false` é o kill-switch imediato.
- **Injection vinda de páginas da web** é defesa **estrutural por prompt** (conteúdo
  = dado), sem sandbox forte. Mitigada pelo escopo estreito do bot (só responde, não
  age) e pela ausência de segredos no contexto. Exfil-via-injection é improvável mas
  não impossível; `WEB_BLOCKED_DOMAINS` permite bloquear destinos conhecidos.
- **Interpretação do modelo:** o modelo escolhe a query/URL a partir de texto não
  confiável; um erro retorna a página errada (read-only) — sem impacto de segurança.
- **Sem persistência:** resultados da web nunca são ingeridos, persistidos ou
  incluídos em resumos.
