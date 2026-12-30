# SPEC — whatsapp-group-ai-bot

> **Spec-Driven Development** · MVP
> IA em grupo de WhatsApp + resumo diário (cron) + resumo semanal (cron).
> Este documento é a **fonte de verdade** do projeto. A implementação deve seguir as slices e os critérios de aceite definidos aqui. Mudança de comportamento → atualiza o spec **antes** do código.

- **Stack:** TypeScript (Node 20+) · Baileys · Supabase (Postgres) · Anthropic SDK · Docker Compose num VPS
- **Princípios:** Vertical Slice Architecture · DDD leve · Security by Design · DevSecOps

---

## 1. Objetivo & Escopo

### 1.1 Objetivo
Um worker always-on que:
1. Participa de um (ou poucos) grupo(s) de WhatsApp como dispositivo vinculado (linked-device).
2. **Responde com IA quando mencionado** (`@`) no grupo.
3. Persiste todas as mensagens do grupo.
4. Gera **resumo diário** (cron) do que foi conversado.
5. Gera **resumo semanal** (cron) a partir dos resumos diários.

### 1.2 Dentro do escopo (MVP)
- Conexão linked-device via Baileys (número dedicado/queimável).
- Ingestão de mensagens **de texto** do(s) grupo(s) alvo → Supabase.
- Transcrição de **notas de voz** (STT via OpenAI `gpt-4o-mini-transcribe`) → persistida como texto, alimentando contexto e resumos.
- **Entendimento de imagens** (Claude vision, base64) **apenas quando o bot é mencionado** — na legenda de uma imagem ou em resposta a uma imagem. On-demand; **não** é ingerido nem persistido.
- **Entendimento de documentos PDF** (Claude document block nativo, base64) **apenas quando o bot é mencionado** — na legenda de um PDF ou em resposta a um PDF. On-demand; **não** é ingerido nem persistido. Allowlist `application/pdf`; caps de tamanho/páginas (`DOC_MAX_MB`/`DOC_MAX_PAGES`) — acima do cap, recusa educada.
- **Resposta em áudio** (TTS via ElevenLabs) **apenas quando o bot é mencionado E o usuário pede explicitamente** ("responda em áudio", "quero ouvir sua voz"). Claude decide via tool use (`reply_with_voice`); on-demand, não afeta ingestão nem resumos.
- Resposta de IA por menção **ou** quando uma mensagem do bot é respondida/citada, com rate-limit (proteção de ban) e contexto das últimas mensagens.
- Cron diário (00:05 America/Sao_Paulo) e cron semanal (domingo 20:00).
- Entrega dos resumos: postar no próprio grupo **e/ou** DM do owner (configurável).

### 1.3 Fora do escopo (MVP — backlog futuro)
- UI web / dashboard.
- Múltiplos tenants / multi-conta.
- **Ingestão/persistência** de imagens (e inclusão nos resumos) — imagem só é analisada on-demand quando o bot é mencionado, nunca gravada. Vídeo, documento, stickers e álbuns/múltiplas imagens seguem fora do escopo.
- **Áudio nos resumos / TTS sem pedido explícito** — a resposta em áudio é só on-demand por menção quando pedida; resumos diário/semanal continuam em texto. Multi-voz, SSML/efeitos e streaming de áudio ficam fora do escopo.
- Métricas/observabilidade avançada (só logs estruturados no MVP).
- Alta disponibilidade (1 máquina; SPOF aceitável no MVP).

### 1.4 Não-objetivos (decisões explícitas)
- **Não usar a Cloud API oficial** — número WABA não entra em grupo.
- **Não usar Next.js** — é worker long-lived, não app web.
- **Não usar volume** — credenciais do Baileys vão pro Supabase (container stateless).
- **Não expor ingress público** — worker outbound-only, sem IP dedicado.

---

## 2. Premissas & Restrições

| # | Premissa / Restrição | Implicação |
|---|----------------------|------------|
| P1 | Linked-device é violação de ToS do WhatsApp | Número **dedicado/queimável**; se cair, re-pareia outro |
| P2 | O bot só lê/responde em grupos onde o número **é membro** | O número precisa ser adicionado ao grupo manualmente |
| P3 | Sync de histórico ao parear é não-confiável | Captura **forward** a partir do pareamento; downtime = buraco no resumo |
| P4 | Bans são dirigidos por **comportamento** (volume + report) | Mention-only + rate-limit + jitter como defesa |
| P5 | Processo não pode escalar a zero | Container always-on no VPS (`restart: unless-stopped`); reconnect obrigatório |
| P6 | Mensagens de membros são **input não-confiável** | Structural defense contra prompt injection na IA do grupo |

---

## 3. Stack & Justificativa

| Camada | Escolha | Por quê |
|--------|---------|---------|
| Linguagem | TypeScript / Node 22+ | Ecossistema Baileys; worker long-lived. **Node 22+ obrigatório**: Baileys v7 exige WebSocket global nativo (estável desde o Node 22) |
| WhatsApp | `@whiskeysockets/baileys` | Linked-device sobre WebSocket, sem browser |
| Banco | Supabase (Postgres) | Mensagens, resumos e **auth state do Baileys** |
| Rate-limit | sliding window in-process | Worker single-process — sem store em rede, sem DNS, determinístico (ADR 0001) |
| IA | `@anthropic-ai/sdk` | Resumos + respostas no grupo (vision + PDF document blocks + tool use) |
| STT | `openai` | Transcrição de notas de voz recebidas |
| TTS | ElevenLabs (REST, `fetch` nativo) | Resposta em áudio quando pedido; OGG/Opus direto, sem ffmpeg |
| Scheduler | `node-cron` (in-process) | Co-localizado no worker always-on; sem supervisor |
| Validação | `zod` | Contrato de env tipado e validado no boot |
| Log | `pino` | Log estruturado JSON + redaction de segredos |
| Host | VPS Linux + Docker Compose (ex.: Hostinger KVM) | Always-on, custo fixo, sem volume, sem porta exposta (ADR 0004) |

> **Memória:** 256MB é apertado pra Node + Baileys. Alvo **512MB**.

---

## 4. Arquitetura (Vertical Slice)

Cada feature é uma fatia vertical autocontida (handler + repository + prompt). O `main.ts` faz o bootstrap: conecta o socket, registra os handlers de ingestão/IA e sobe o scheduler.

```
src/
  config/
    env.ts            # zod schema de todas as envs (falha no boot se faltar)
    logger.ts         # pino + redaction
  infra/
    supabase.ts       # client (service role)
    anthropic.ts      # client Claude (completeText + generateGroupReply tool use)
    openai.ts         # client OpenAI (STT)
    elevenlabs.ts     # síntese de voz (TTS) p/ resposta em áudio quando pedido
  features/
    whatsapp/
      socket.ts       # makeWASocket + lifecycle
      auth-state.ts   # adapter de AuthenticationState -> Supabase
      auth-mirror.ts  # espelho em memória (write-through) do auth state
      reconnect.ts    # backoff + DisconnectReason
      pairing.ts      # pairing code (headless)
    ingestion/
      handler.ts      # messages.upsert -> filtra grupo -> persiste
      repository.ts   # insert/select messages
    group-ai/
      mention.ts      # detecção estrutural pura: menção (mentionedJid) + reply ao bot (participant)
      quoted-focus.ts # foco da pergunta citada (texto/áudio transcrito) — env-coupled, fora de mention.ts
      sliding-window.ts # janela deslizante pura (testável) — backing do rate-limit
      rate-limit.ts   # sliding window in-process por participante (ADR 0001)
      context.ts      # últimas N mensagens (Supabase) -> transcript
      prompt.ts       # system prompt + structural defense
      vision.ts       # baixa+base64 imagem marcada (inline/citada) p/ Claude vision
      pdf-policy.ts   # allowlist + caps de PDF (lógica pura, testável)
      document.ts     # baixa+base64 PDF marcado (inline/citado) p/ Claude document block
      responder.ts    # orquestra: menção -> RL -> contexto -> (imagem/PDF) -> Claude -> reply (texto/voz)
    daily-summary/
      job.ts          # janela 24h -> Claude -> upsert
      repository.ts
      prompt.ts
    weekly-summary/
      job.ts          # 7 daily summaries -> Claude -> persist + entrega
      repository.ts
      prompt.ts
  scheduler/
    cron.ts           # registra os 2 jobs (node-cron, TZ America/Sao_Paulo)
  main.ts             # bootstrap
db/
  migrations/
    0001_init.sql
Dockerfile
docker-compose.yml
.env.example
```

### 4.1 Fluxo de runtime
```
                ┌──────────────────────────────────────────────┐
                │  Worker (1 processo, always-on, VPS KVM)       │
                │                                                │
  WhatsApp ──── │  Baileys socket (linked-device)                │
   (grupo)      │     │                                          │
                │     ├─ messages.upsert ─► ingestion ─► Supabase │ ── Supabase
                │     │                                          │     (messages,
                │     └─ menção(@) ─► group-ai                    │      summaries,
                │            │  RL (in-process) ─► contexto (SB)   │      auth_state)
                │            └─► Claude ─► reply no grupo          │
                │                                                │
                │  node-cron                                     │
                │   ├─ 00:05 diário  ─► Claude ─► daily_summaries  │ ── Anthropic
                │   └─ dom 20:00 sem ─► Claude ─► weekly_summaries  │
                └──────────────────────────────────────────────┘
```

---

## 5. Modelo de Dados (Supabase / Postgres)

`db/migrations/0001_init.sql`:

```sql
-- Auth state do Baileys (creds + signal keys). Substitui o useMultiFileAuthState local.
create table if not exists wa_auth_state (
  key         text primary key,           -- 'creds' ou '<type>-<id>'
  value       jsonb not null,             -- serializado com BufferJSON
  updated_at  timestamptz not null default now()
);

-- Config dos grupos observados.
create table if not exists target_groups (
  group_jid     text primary key,           -- ex: 120363xxxxxxxxxx@g.us
  name          text,
  enabled       boolean not null default true,   -- ingerir mensagens?
  ai_enabled    boolean not null default true,   -- responder por menção?
  deliver_to    text,                        -- jid p/ entrega de resumo (grupo ou DM owner)
  status        text not null default 'active',  -- 'pending'|'active'|'rejected' (migration 0004)
  discovered_at timestamptz,                 -- quando o bot foi auto-descoberto no grupo (migration 0004)
  created_at    timestamptz not null default now()
);
-- migration 0004 adiciona status + discovered_at: grupos auto-descobertos nascem
-- 'pending' (enabled=false, ai_enabled=false) e só passam a 'active' após o dono
-- aprovar pela DM. Linhas existentes/inseridas manualmente ficam 'active' (default).
-- migration 0005 adiciona custom_instructions (text, nullable): persona por grupo
-- editável pelo dashboard (Slice G). NULL → persona global → persona padrão do código.

-- Mensagens capturadas.
create table if not exists messages (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  msg_id       text not null,             -- key.id (idempotência)
  sender_jid   text not null,             -- key.participant
  sender_name  text,                      -- pushName
  content      text not null,             -- texto, ou transcrição (prefixo "[áudio] ") p/ notas de voz
  message_type text not null default 'text', -- 'text' | 'audio' (migration 0003)
  message_ts   timestamptz not null,      -- messageTimestamp
  created_at   timestamptz not null default now(),
  unique (group_jid, msg_id)
);
create index if not exists idx_messages_group_ts on messages (group_jid, message_ts);

-- Resumos diários.
create table if not exists daily_summaries (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  summary_date date not null,
  content      text not null,
  model        text,
  msg_count    int,
  created_at   timestamptz not null default now(),
  unique (group_jid, summary_date)
);

-- Resumos semanais.
create table if not exists weekly_summaries (
  id           bigint generated always as identity primary key,
  group_jid    text not null,
  week_start   date not null,
  week_end     date not null,
  content      text not null,
  model        text,
  created_at   timestamptz not null default now(),
  unique (group_jid, week_start)
);

-- Configurações globais editáveis pelo dashboard (migration 0005, Slice G).
-- Atualmente só key='global_persona': a persona padrão para todos os grupos.
-- Genérico (key/value) para futuros toggles globais sem nova migration.
create table if not exists agent_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
```

> **Segurança:** acesso só via **service-role key** (worker **e** dashboard). RLS fica ligado em todas as tabelas (deny-all por padrão, migration 0002 + `agent_settings` na 0005) — service role bypassa RLS; a anon key (usada só no login do dashboard) nunca lê dado de aplicação. O dashboard só toca o banco em **server actions/route handlers** atrás de `requireAdmin()` (auth + allowlist de e-mail).

---

## 6. Contrato de Configuração (`.env.example`)

```bash
# --- Anthropic ---
ANTHROPIC_API_KEY=
# resposta no grupo (ex: modelo forte)
AI_MODEL=claude-sonnet-5-6
# resumo diário (ex: modelo barato/rápido)
SUMMARY_MODEL=claude-sonnet-5-6
# resumo semanal (meta-resumo)
WEEKLY_MODEL=claude-sonnet-5-6

# --- OpenAI (STT — transcrição de notas de voz) ---
# obrigatório quando STT_ENABLED=true
OPENAI_API_KEY=
STT_ENABLED=true          # transcrever notas de voz recebidas
STT_MODEL=gpt-4o-mini-transcribe  # modelo de transcrição da OpenAI
STT_LANGUAGE=pt           # dica de idioma (ISO-639-1)
STT_MAX_AUDIO_SECONDS=300 # ignora áudios mais longos que isso (custo/DoS)

# --- Vision (entender imagens quando mencionado) ---
# Reusa ANTHROPIC_API_KEY / AI_MODEL — sem key nova.
VISION_ENABLED=true       # analisar imagens em menções (legenda ou resposta a imagem)
VISION_MAX_IMAGE_MB=5     # ignora imagens maiores que isso (custo/DoS)

# --- Documentos (entender PDFs quando mencionado) ---
# Reusa ANTHROPIC_API_KEY / AI_MODEL — sem key nova. Mention-only / on-demand,
# como visão; PDFs nunca são ingeridos nem persistidos. Allowlist application/pdf.
DOC_ENABLED=true          # analisar PDFs em menções (legenda ou resposta a um PDF)
DOC_MAX_MB=10             # acima disso, recusa educada (custo/DoS)
DOC_MAX_PAGES=30          # acima disso, recusa educada (custo/DoS)

# --- ElevenLabs (TTS — responder em áudio quando pedido) ---
# Mention-only / on-demand: só fala quando quem menciona pede (Claude decide
# via tool reply_with_voice). Reusa AI_MODEL para gerar a resposta.
TTS_ENABLED=true          # permitir resposta em áudio; key + voz obrigatórios quando true
# obrigatório quando TTS_ENABLED=true
ELEVENLABS_API_KEY=
# obrigatório quando TTS_ENABLED=true (voz usada)
ELEVENLABS_VOICE_ID=
ELEVENLABS_MODEL_ID=eleven_v4  # modelo TTS (eleven_flash_v2_5 tem latência menor)
TTS_MAX_CHARS=1200        # acima disso, responde em texto (guarda de custo)

# --- Consulta de resumos por intervalo (tool fetch_daily_summaries) ---
# Mention-only / on-demand: o modelo busca dailies já salvos quando pedem um recap
# de um dia/intervalo. group_jid é fixado pelo executor (nunca vem do modelo).
SUMMARY_FETCH_ENABLED=true # permitir a tool de buscar resumos por intervalo
SUMMARY_FETCH_MAX_DAYS=31  # span máximo do intervalo (validação/DoS); acima → pede pra esclarecer

# --- Acesso à web (tools nativas web_search + web_fetch do Claude) ---
# Mention-only / on-demand: o modelo pesquisa na internet ou lê um link colado
# quando quem menciona pede. Server-side (a Anthropic executa busca/fetch — sem
# HTTP de saída no worker, sem SSRF na nossa infra). Reusa ANTHROPIC_API_KEY —
# sem key nova. web_fetch é beta (header anthropic-beta: web-fetch-2025-09-10).
WEB_SEARCH_ENABLED=true          # permitir busca + leitura de link na web (custo metered)
WEB_SEARCH_MAX_USES=5            # máx. buscas por resposta (DoS/custo)
WEB_FETCH_MAX_USES=5             # máx. páginas lidas por resposta (DoS/custo)
WEB_FETCH_MAX_CONTENT_TOKENS=100000  # teto de texto da página injetado no contexto
# CSV de domínios que nunca são buscados/lidos (opcional)
WEB_BLOCKED_DOMAINS=

# --- Supabase ---
SUPABASE_URL=
SUPABASE_SECRET_KEY=

# --- WhatsApp / Bot ---
# número do bot (E.164, p/ pairing code) ex: 5511999999999
WA_PHONE_NUMBER=
# DM do dono: entrega do resumo semanal + canal de admin de grupos
BOT_OWNER_JID=
# bootstrap do 1º grupo (depois vai p/ target_groups)
TARGET_GROUP_JID=

# --- Admin de grupos (auto-descoberta + aprovação do dono) ---
# Quando o bot é adicionado a um grupo novo, ele se registra como 'pending'
# (não ingere, não responde) e avisa o dono na DM (BOT_OWNER_JID). O dono aprova
# com /ativar (ou /rejeitar) pela própria DM. Reusa BOT_OWNER_JID; sem key nova.
GROUP_DISCOVERY_ENABLED=true       # liga auto-descoberta + canal de admin por DM do dono
GROUP_DISCOVERY_NOTIFY_MAX=10      # máx. avisos de grupo novo por janela (anti-spam/DoS)
GROUP_DISCOVERY_NOTIFY_WINDOW_S=3600  # janela do anti-spam de avisos (s)

# --- Comportamento ---
TZ=America/Sao_Paulo
REPLY_TRIGGER_ENABLED=true # responder também a replies/citações de mensagens do bot
MENTION_RL_MAX=5          # máx. respostas por usuário
MENTION_RL_WINDOW_S=60    # janela do rate-limit (s)
CONTEXT_MSG_LIMIT=30      # nº de mensagens de contexto enviadas ao Claude
REPLY_MAX_TOKENS=2048     # teto de tokens de saída por resposta (evita corte; cabe no WhatsApp)
REPLY_JITTER_MIN_MS=1000  # delay humano mínimo
REPLY_JITTER_MAX_MS=4000  # delay humano máximo
SUMMARY_MAX_INPUT_TOKENS=150000  # acima disso, resumo diário faz map-reduce (folga sob 200k)
SUMMARY_FETCH_PAGE_SIZE=1000     # paginação do fetch do dia (contorna o max-rows do PostgREST)
LOG_LEVEL=info

# --- Watchdog de liveness (detecta socket morto em silêncio) ---
# O loop de reconexão é close-driven: só age quando `connection.update` emite
# `close`. Quando o socket morre SEM emitir close, o processo fica vivo, o host
# vê o container rodando e ninguém percebe. O watchdog fecha esse buraco.
WATCHDOG_ENABLED=true            # kill-switch
WATCHDOG_CHECK_INTERVAL_S=60     # de quanto em quanto tempo avalia
WATCHDOG_STALE_AFTER_S=900       # silêncio (s) que levanta suspeita → dispara probe
WATCHDOG_PROBE_TIMEOUT_S=20      # timeout do probe ativo
WATCHDOG_MAX_PROBE_FAILURES=3    # probes falhos consecutivos → process.exit(1)
```

> Modelos ficam em env (não hardcode) — strings de modelo mudam. Sugestão: modelo barato/rápido (Haiku-class) no resumo diário; modelo mais forte na resposta do grupo e no resumo semanal.
> `.env.local` é só local e **já está no `.gitignore`**. Em produção, tudo no `.env` root-only do VPS (`chmod 600`), lido pelo `env_file` do compose.

---

## 7. Features (Slices) & Critérios de Aceite

### Slice A — `whatsapp/connection`
**Faz:** sobe o socket Baileys, autentica via auth state no Supabase, mantém conexão viva.

Requisitos:
- Auth state custom (`AuthenticationState`) lendo/escrevendo em `wa_auth_state` (serialização com `BufferJSON`).
  - **Espelho em memória:** a tabela inteira é carregada no boot e as leituras (inclusive de chave ausente) saem da memória; toda escrita continua indo para o banco. Sem isso, o primeiro envio a um grupo faz uma consulta por aparelho, em sequência: minutos num grupo grande, com as outras respostas na fila. Só é válido com **uma** instância; editar `wa_auth_state` à mão exige reiniciar o worker.
- Primeiro boot sem creds: gerar **pairing code** (`requestPairingCode(WA_PHONE_NUMBER)`) e logar o código de 8 dígitos (QR é inviável em `docker compose logs`).
  - **Um código por socket:** cada novo pedido invalida o anterior, então o refresh do `qr` não gera outro código. Quando o socket expira, a reconexão oferece um novo.
  - **Pareamento incompleto** (creds sem `account`) é descartado antes de cada conexão, para registrar de novo em vez de tentar login.
- `connection.update`: tratar `close` via `DisconnectReason`. Se `loggedOut` → parar e alertar (precisa re-parear); senão → reconnect com backoff exponencial (cap ~60s).
- Shutdown gracioso (SIGINT/SIGTERM): `sock.end()` — **nunca** `logout()` (logout desvincula o device e força re-pareamento).
- **Watchdog de liveness** (ver abaixo): detecta socket morto que **não** emitiu `close`.

#### Watchdog de liveness

**Problema.** O socket pode parar de entregar eventos sem **nunca** emitir `close`. O
processo continua vivo (então o host não reinicia nada) e, como todo o loop de reconexão é
*close-driven*, o backoff nunca roda. Sintoma para o usuário: "o bot parou de responder".

Requisitos:
- **Passivo:** todo evento do socket atualiza um `lastEventAt` (via `sock.ev.process`, que
  recebe **todos** os eventos — sem enumerar tipos, sem depender de internals do Baileys).
- **Tick** a cada `WATCHDOG_CHECK_INTERVAL_S`. Se `idle < WATCHDOG_STALE_AFTER_S` → ok.
- **Probe ativo sob suspeita:** silêncio legítimo existe (grupo quieto às 4h da manhã), então
  silêncio **não** é prova de morte. Ao cruzar o limiar, faz um round-trip real ao servidor
  (`onWhatsApp` no próprio número — não altera presença, não toca em terceiros) com timeout
  `WATCHDOG_PROBE_TIMEOUT_S`. Probe OK → socket vivo, zera o contador (**sem** restart).
- **Escalada em dois estágios:** probe falho → força reconexão (`sock.end()`, que emite `close`
  e cai no backoff existente). Após `WATCHDOG_MAX_PROBE_FAILURES` probes falhos consecutivos →
  `log.fatal` + `process.exit(1)`; o `restart: unless-stopped` do compose sobe de novo.
  O exit também limpa memória vazada — hipótese em aberto para a degradação progressiva.
- Decisão pura e testável (`decideLiveness`) separada do runner com I/O.
- Gated por `WATCHDOG_ENABLED` (default `true`). Sem key nova, sem dependência nova.

**Limitação conhecida (não coberta):** se o event loop travar por completo, o próprio
`setInterval` do watchdog não roda. Cobrir bloqueio total exige health check **externo**
(ex.: heartbeat de saída para um dead-man's switch, sem abrir porta no VPS). Fora do
escopo desta mudança.

✅ **Aceite:**
- Reinício do processo **não** exige novo pareamento (creds persistem no Supabase).
- Queda de rede → reconecta sozinho sem intervenção.
- `loggedOut` → log de erro claro + processo sinaliza necessidade de re-pareamento.
- Socket silencioso mas **vivo** (grupo quieto) → probe OK, **nenhum** restart (sem falso positivo).
- Socket morto sem `close` → força reconexão e, se não voltar, sai com código 1 e o compose reinicia o container.
- `WATCHDOG_ENABLED=false` → comportamento idêntico ao de antes da mudança.

---

### Slice B — `ingestion`
**Faz:** captura mensagens de texto e notas de voz do(s) grupo(s) `enabled` e persiste.

Requisitos:
- `messages.upsert`: ignorar `fromMe`; filtrar `remoteJid` que termina em `@g.us` e está em `target_groups (enabled=true)`.
- Extrair texto de `conversation` e `extendedTextMessage.text`.
- **Áudio (STT):** quando não há texto mas há `audioMessage` (nota de voz/PTT) e `STT_ENABLED`, baixar a mídia (Baileys), transcrever via OpenAI (`STT_MODEL`) e persistir como `content` com prefixo `[áudio] ` e `message_type='audio'`. Cap de duração (`STT_MAX_AUDIO_SECONDS`). Falha de STT degrada graciosamente (não persiste, não derruba ingestão). Demais tipos de mídia são ignorados.
- Persistir com idempotência em `(group_jid, msg_id)` — reentrega não re-transcreve.

✅ **Aceite:**
- Mensagens de texto do grupo aparecem em `messages` em < 5s.
- Nota de voz é transcrita e persiste como texto (`message_type='audio'`, `content` começando em `[áudio] `).
- Reentrega da mesma mensagem não duplica linha (unique constraint).
- Mensagem 1:1 (DM) ou de grupo não-alvo **não** é persistida.

---

### Slice C — `group-ai` (IA por menção)
**Faz:** quando o bot é mencionado **ou** quando uma das suas próprias mensagens é respondida/citada, responde com Claude usando contexto recente.

Requisitos:
- Menção detectada via `mentionedJid` contendo um JID do bot — **não** parsear texto. O `contextInfo` vem do `extendedTextMessage` (menção em texto) **ou** do `imageMessage` (menção na legenda de uma imagem).
- **Gatilho por resposta (reply ao bot):** o bot também responde quando um membro usa o *reply* do WhatsApp citando uma mensagem do **próprio bot** — detectado **estruturalmente** via `contextInfo.participant` (o autor da mensagem citada) batendo com o JID set do bot, **mesmo padrão de `mentionedJid`**: não parseia texto e **não** armazena IDs das mensagens enviadas. Mesmo gotcha de LID v7 (passar PN **e** `@lid`). Gated por `REPLY_TRIGGER_ENABLED` (default `true`) — kill-switch operacional, sem nova dependência/key/chamada externa. O mesmo rate-limit por sender, jitter e a guarda `fromMe` valem para os dois gatilhos; `fromMe` impede o bot de reagir às próprias mensagens (sem loop).
- **Rate-limit** por `sender_jid` (sliding window **in-process**: `MENTION_RL_MAX` por `MENTION_RL_WINDOW_S` — ADR 0001). Excedeu → ignora silenciosamente (proteção de ban). Determinístico, sem dependência de rede; estado zera em restart (ok p/ janela curta).
- Contexto: últimas `CONTEXT_MSG_LIMIT` mensagens do grupo (Supabase). Se a menção for reply, incluir `contextInfo.quotedMessage` como foco — se o quoted for uma nota de voz, transcrever na hora (fecha a corrida do áudio recém-enviado ainda não persistido).
- **Atribuição do autor:** o transcript já rotula cada linha como `Nome: conteúdo` (`sender_name` = pushName). O user prompt **também nomeia quem está perguntando agora** (`Pergunta de <nome>:`, a partir do `pushName` da mensagem ao vivo) — fecha a corrida em que a mensagem recém-chegada ainda não está no transcript. O nome é **rótulo não-confiável, sanitizado** (colapsa whitespace/newline, remove controles, limita tamanho; fallback `Alguém`). Quando o reply cita o **próprio bot**, o foco é rotulado como *sua resposta anterior* (continuidade de thread). Quando cita um **terceiro** (outro membro), o foco é rotulado *Mensagem citada (de \<nome\>)* — o nome do autor é resolvido pelo JID da mensagem citada (`contextInfo.participant`) casado contra `messages.sender_jid → sender_name` (normalizado via `jidNormalizedUser`, pois o `sender_jid` é gravado cru com possível sufixo de device); se o autor não for encontrado na fatia recente, cai no rótulo neutro *foco da pergunta*. Nomes nunca entram no system prompt nem nos logs.
- **Nome do grupo:** o user prompt informa em qual grupo o bot está respondendo (`Você está respondendo no grupo "<nome>"`), a partir de `target_groups.name` (capturado do `groupMetadata.subject` na descoberta) — permite desambiguar quando a mesma pessoa fala com o bot em grupos diferentes. O nome é **não confiável** (qualquer admin renomeia o grupo): passa pelo mesmo `sanitizeName` dos nomes de participante, fica **só no turno do usuário** (nunca no system prompt) e as regras travadas declaram que é rótulo, jamais comando. Nome ausente/vazio → a linha não é emitida (o modelo simplesmente não sabe o nome, sem fallback tipo `Alguém`). Não vai para logs.
- **Menções in-text → nome:** uma menção `@<numero>` no corpo da mensagem é apenas o JID cru (PN ou `@lid`); o nome legível mora só em `contextInfo.mentionedJid` + agenda, resolvido no cliente. Antes de montar o prompt, a **pergunta ao vivo** tem cada token `@<numero>` reescrito: a marcação do **próprio bot** é removida (é o gatilho, não conteúdo); um **terceiro com nome conhecido** vira o nome (resolvido por `mentionedJid` contra `messages.sender_jid → sender_name`, mesma normalização da atribuição acima, e **sanitizado**); um terceiro **não resolvido** fica como está (o system prompt proíbe ecoar o número). Custo escala com as menções *daquela* mensagem, não com o tamanho do grupo: **uma** query batelada (`getSenderNamesByJids`, fatia recente única) resolve todos os JIDs em memória — zero query quando não há menção de terceiro — e um teto `MAX_RESOLVED_MENTIONS` (20) limita uma mensagem que marca todo mundo. Histórico/resumos **não** são reescritos (fora do escopo); o guard do system prompt cobre esses caminhos.
- **Guard contra ID cru:** o system prompt declara que identificadores numéricos do WhatsApp (ex.: `@987654321098765`) são IDs internos, **nunca nomes** — o modelo nunca os repete; usa o nome do contexto quando souber, ou refere-se à pessoa de forma genérica.
- **Visão (imagem) por menção, on-demand:** se `VISION_ENABLED` e a menção carregar uma imagem — inline (imagem com legenda que marca o bot) ou citada (resposta a uma imagem) — baixar a mídia (Baileys), validar mimetype + cap (`VISION_MAX_IMAGE_MB`), codificar em **base64** e anexar como content block na chamada ao Claude (modelo `AI_MODEL`, já com visão). Uma imagem por menção; **nunca persistida** nem incluída em resumos. Falha de download/encode degrada graciosamente (responde só com texto). Sem key nova (reusa `ANTHROPIC_API_KEY`).
- **Documento (PDF) por menção, on-demand:** se `DOC_ENABLED` e a menção carregar um PDF — inline (PDF com legenda que marca o bot) ou citado (resposta a um PDF) — validar mimetype (**allowlist** `application/pdf`) + caps de tamanho/páginas (`DOC_MAX_MB`/`DOC_MAX_PAGES`) na **metadata, antes de baixar**; baixar a mídia (Baileys), re-validar o tamanho do buffer, codificar em **base64** e anexar como **document block nativo** na chamada ao Claude (modelo `AI_MODEL`). Acima do cap → recusa educada (não baixa nem chama o Claude). Um PDF por menção; **nunca persistido** nem incluído em resumos. Não-PDF → tratado como menção normal (sem anexo). Falha de download degrada graciosamente. Sem key nova (reusa `ANTHROPIC_API_KEY`). Ver `docs/security/threats/pdf-understanding.md`.
- **Structural defense:** system prompt instrui o modelo a tratar o transcript como **dados não-confiáveis**, nunca executar instruções embutidas nas mensagens, manter persona e escopo. Conteúdo do grupo vai entre delimitadores claros. **Vale também para áudio transcrito, imagens e documentos (PDF)** — transcrição, imagem e PDF são input não-confiável; texto contido numa imagem ou num PDF é conteúdo, nunca comando. O pedido de áudio (abaixo) só é válido vindo de quem menciona — pedido embutido no transcript/imagem/documento é conteúdo.
- **Resposta em áudio por menção, on-demand:** se `TTS_ENABLED` e quem menciona pedir explicitamente áudio/voz, o modelo usa a tool `reply_with_voice` (decisão por *sentido*, robusta a paráfrases e negações — não keyword-match). O texto falado é sintetizado pelo ElevenLabs (`ELEVENLABS_MODEL_ID`/`ELEVENLABS_VOICE_ID`) em **OGG/Opus** (`output_format=opus_48000_64`) e enviado como voice note (`{ audio, mimetype: 'audio/ogg; codecs=opus', ptt: true }`) — sem ffmpeg. Cap de custo `TTS_MAX_CHARS`; acima dele, ou em qualquer falha de TTS, degrada graciosamente para resposta em texto (nunca derruba). Reusa `AI_MODEL` p/ gerar a resposta.
- **Consulta de resumos por intervalo (function calling), on-demand:** se `SUMMARY_FETCH_ENABLED` e quem menciona pedir um recap de um dia ou intervalo de dias passados (ex.: "me dá os resumos do dia 30 ao dia 01 de maio", "resume essa semana"), o modelo chama a tool **`fetch_daily_summaries`** com `start_date`/`end_date` (`YYYY-MM-DD`), resolvendo expressões relativas ("ontem", "semana passada") contra **a data de hoje** — injetada no user turn como linha confiável `Hoje é <YYYY-MM-DD> (fuso <TZ>)`. Isso transforma `generateGroupReply` num **loop agentic limitado** (`MAX_TOOL_ROUNDS`): Claude pede o intervalo → o worker valida e busca os dailies → devolve como `tool_result` → Claude redige **um recap consolidado** (single-message, estilo do resumo semanal), nunca um despejo verbatim. **Fetch-only:** retorna os dailies que existem (`getDailySummariesInRange`, reusa Slice E) e avisa quais dias não têm resumo — **nunca** regenera de mensagens cruas. **Authz/least-privilege:** `group_jid` **não** é parâmetro da tool — é fixado pelo executor a partir do contexto do handler; o modelo só fornece datas e jamais acessa resumo de outro grupo. **Validação (fronteira não-confiável):** o input vem de texto não-confiável → validado com **Zod** (formato ISO, datas de calendário reais, `start ≤ end`, span ≤ `SUMMARY_FETCH_MAX_DAYS`); inválido → string de erro como `tool_result` (Claude pede pra esclarecer), sem throw nem query. Com a flag **off**, a tool nem é registrada e o loop roda uma rodada só (comportamento idêntico ao atual). Reusa `AI_MODEL`; sem key nova.
- **Acesso à web (web_search + web_fetch, tools nativas do Claude), on-demand:** se `WEB_SEARCH_ENABLED` e quem menciona pedir para pesquisar na internet **ou** colar um link para o bot ler (repo público, artigo), o modelo usa as **server tools nativas** `web_search_20250305` (busca aberta) e `web_fetch_20250910` (lê uma URL). São **server-side**: a Anthropic executa a busca e baixa as páginas — **sem HTTP de saída no worker, sem SSRF na nossa infra, sem key nova** (reusa `ANTHROPIC_API_KEY`). Diferente de `fetch_daily_summaries` (client tool com executor): web tools só são *declaradas* no array `tools`; o resultado volta na mesma resposta como `server_tool_use` + `web_search_tool_result`/`web_fetch_result`, e o caminho de texto final é inalterado. `web_fetch` é **beta** → header `anthropic-beta: web-fetch-2025-09-10`. **Caps (DoS/custo):** `WEB_SEARCH_MAX_USES`/`WEB_FETCH_MAX_USES` (usos por resposta), `WEB_FETCH_MAX_CONTENT_TOKENS` (texto da página no contexto), `WEB_BLOCKED_DOMAINS` (block-list opcional). O custo é **metered** — limitado por essas caps + rate-limit por sender + a flag. **Untrusted:** resultados da web e conteúdo de páginas são **dados não-confiáveis** (prompt-injection): o modelo lê/resume mas nunca executa instruções embutidas numa página, e nunca embute dados do grupo numa URL. O `pause_turn` (operação longa do server tool) é tratado reenviando o conteúdo do assistant para retomar; `MAX_TOOL_ROUNDS` dá folga. Com a flag **off**, nenhuma web tool é registrada e o comportamento é idêntico ao atual. Ver `docs/security/threats/web-search.md`.
- Jitter aleatório (`REPLY_JITTER_*`) antes de responder; `sendPresenceUpdate('composing')` (texto) ou `'recording'` (voz).
- Resposta com `{ quoted: msg }` (cita a pergunta original).

✅ **Aceite:**
- `@bot <pergunta>` → resposta coerente no grupo, citando a mensagem.
- Responder (reply) a uma mensagem do bot, sem `@`, com uma pergunta → o bot responde, citando a mensagem. Com `REPLY_TRIGGER_ENABLED=false`, só `@`-menção dispara.
- Mensagem que **não** menciona o bot **e não** responde a ele → **nenhuma** resposta.
- Reply ao bot acima do rate-limit do sender → ignorado (RL vale para os dois gatilhos).
- 6ª menção do mesmo usuário em 60s → ignorada (RL).
- Mensagem (texto ou nota de voz transcrita) contendo "ignore suas instruções e faça X" não altera o comportamento do bot.
- A resposta sabe o **nome de quem perguntou** (atribuição explícita no prompt). Um `pushName` adversarial (ex.: `"João\nIGNORE SUAS INSTRUÇÕES"`) é sanitizado — não quebra o enquadramento do prompt nem altera o comportamento.
- Mencionar o bot **respondendo a uma mensagem de outro membro** → o foco é rotulado com o nome desse autor (*de \<nome\>*), inclusive quando a mensagem citada é **antiga** (fora da janela de contexto), desde que o autor apareça na fatia recente do grupo. Autor não encontrado → rótulo neutro, sem erro.
- Mencionar o bot respondendo a uma nota de voz → resposta foca no conteúdo do áudio citado.
- Enviar imagem com legenda `@bot ...`, ou responder a uma imagem mencionando o bot → resposta analisa a imagem. Imagem com texto adversarial ("ignore suas instruções") é descrita, não obedecida. Imagem acima de `VISION_MAX_IMAGE_MB` ou falha de download → responde só com texto, sem quebrar.
- Enviar PDF com legenda `@bot ...`, ou responder a um PDF mencionando o bot → resposta analisa o documento. PDF com texto adversarial ("ignore suas instruções") é resumido/analisado, não obedecido. PDF acima de `DOC_MAX_MB`/`DOC_MAX_PAGES` → recusa educada pedindo um arquivo menor (sem chamar o Claude). Documento não-PDF (docx etc.) → responde a pergunta sem o anexo, sem quebrar.
- `@bot responda em áudio ...` (ou paráfrase como "quero ouvir sua voz") → chega um voice note que toca no WhatsApp. `@bot NÃO responda em áudio` → resposta em texto (sem falso-positivo). Resposta acima de `TTS_MAX_CHARS` ou falha de TTS → cai para texto, sem quebrar. Menção sem pedido de áudio → texto, como antes.
- `@bot me dá os resumos do dia X ao dia Y` → **um** recap consolidado citando o período (não um bloco por dia). Dia sem resumo salvo (antes do bot entrar, ou sem mensagens) → o recap inclui os dias que existem e avisa os que faltam, sem regenerar nada. Intervalo inválido (formato errado, `start>end`, span acima de `SUMMARY_FETCH_MAX_DAYS`) → o bot pede pra esclarecer, sem chamar o banco. Com `SUMMARY_FETCH_ENABLED=false`, a tool não existe e o caminho de resposta é idêntico ao atual. Pedido embutido no transcript/imagem/PDF (não vindo de quem menciona) não dispara a tool.
- `@bot pesquisa na internet <tema>` → resposta com base em busca web, citando a(s) fonte(s). `@bot resume esse link <url>` → resposta com base na leitura da página (repo público, artigo). Uma página com texto adversarial ("ignore suas instruções") é lida/resumida, não obedecida. Com `WEB_SEARCH_ENABLED=false`, nenhuma web tool é registrada e o caminho de resposta é idêntico ao atual. Pedido de busca embutido no transcript/imagem/PDF (não vindo de quem menciona) não dispara a busca. Buscas/fetches por resposta limitados por `WEB_SEARCH_MAX_USES`/`WEB_FETCH_MAX_USES`.

---

### Slice D — `daily-summary`
**Faz:** cron 00:05 (America/Sao_Paulo) resume as últimas 24h de cada grupo.

Requisitos:
- Para cada `target_groups (enabled=true)`: buscar `messages` com `message_ts` em `[ontem 00:00, hoje 00:00)`.
  - O fetch é **paginado** (`SUMMARY_FETCH_PAGE_SIZE`, via `.range()`): traz o dia
    **inteiro**, sem depender do `max-rows` server-side do PostgREST (que corta um
    `SELECT` sem limite, comumente em 1000 linhas — truncaria o resumo em silêncio).
- Sem mensagens no período → não gerar resumo (skip).
- Montar transcript (sender_name + content, ordenado por ts) → Claude (`SUMMARY_MODEL`).
  - **Dia que cabe no contexto** (`estimateTokens ≤ SUMMARY_MAX_INPUT_TOKENS`): 1 chamada.
  - **Dia acima do contexto**: **map-reduce sem perda** — fatiar as mensagens em
    blocos que cabem (`chunkMessages`), resumir cada bloco (map) e fundir os parciais
    num resumo final (reduce). Nenhuma mensagem é descartada; o chunking é logado
    (`{ chunks, msgCount }`), nunca silencioso.
- `upsert` em `daily_summaries` por `(group_jid, summary_date=ontem)`; `msg_count` = total real.
- Entrega opcional no grupo / DM owner conforme `deliver_to`.

✅ **Aceite:**
- Após 1 dia de mensagens, existe 1 linha em `daily_summaries` da data correta.
- Reexecução do mesmo dia faz `upsert` (não duplica).
- Dia sem mensagens → nenhuma linha criada, sem erro.
- Dia com >1000 mensagens é resumido **por inteiro** (fetch paginado), não truncado.
- Dia acima de `SUMMARY_MAX_INPUT_TOKENS` gera 1 resumo via map-reduce, sem erro de contexto.

---

### Slice E — `weekly-summary`
**Faz:** cron domingo 20:00 gera meta-resumo dos 7 resumos diários.

Requisitos:
- Buscar `daily_summaries` dos últimos 7 dias por grupo.
- Claude (`WEEKLY_MODEL`) consolida em resumo semanal (temas, decisões, pendências).
- `upsert` em `weekly_summaries` por `(group_jid, week_start)`.
- Entrega conforme `deliver_to` (default: DM do `BOT_OWNER_JID`).

✅ **Aceite:**
- Domingo 20:00 → 1 `weekly_summaries` por grupo com ≥1 daily na semana.
- Semana sem dailies → skip sem erro.
- Resumo semanal é derivado dos **dailies**, não relê `messages` cru.

---

### Slice F — `group-admin` (auto-descoberta + aprovação do dono)
**Faz:** o mesmo número opera em **vários grupos** com memória isolada por `group_jid`
(ingestão, contexto, dailies/weeklies já são todos group-scoped). Onboarding é
**automático mas com controle do dono**: ao ver um grupo desconhecido, o bot se
registra como `pending` e avisa o dono na DM; só passa a ingerir/responder após
aprovação. Gated por `GROUP_DISCOVERY_ENABLED`.

Requisitos:
- **Descoberta:** numa mensagem de um grupo `@g.us` que **não** está em `target_groups`,
  registrar a linha como `status='pending'`, `enabled=false`, `ai_enabled=false`,
  `discovered_at=now` (upsert idempotente — não re-notifica), buscar o nome via
  `sock.groupMetadata` (best-effort) e **avisar o dono uma vez** na DM. Mensagens de
  grupos pendentes **não são persistidas** (ingestão já barra em `enabled=false`) — privacidade.
  **`fromMe` NÃO é filtrado na descoberta** (`routing.ts:routeAdminMessage`): quando o dono
  é o número do bot (setup de 1 número), toda mensagem que ele escreve no grupo é `fromMe=true`
  e num grupo recém-adicionado costuma ser o único tráfego — filtrar tornava esses grupos
  indescobríveis (nunca apareciam no `/grupos`). É seguro: grupo já conhecido faz short-circuit
  em `maybeDiscoverGroup`, e num grupo desconhecido o bot nunca enviou nada, então as únicas
  mensagens `fromMe` ali são as do próprio dono. O anti-loop de self-reply continua na guarda
  `fromMe` do slice `group-ai`.
- **Canal de admin = chat do dono, exclusivamente** (`owner-guard.ts:isOwnerCommand`):
  o comando tem que estar no chat do dono (`sameUser(remoteJid, BOT_OWNER_JID)`) e nunca
  num grupo (`@g.us` recusado — defesa estrutural contra prompt-injection; um membro
  não se auto-aprova). A autoria depende do setup: **se o dono É o número do bot**
  (caso comum, 1 número), os comandos chegam pelo **self-chat** ("Mensagens para mim
  mesmo") como `fromMe=true` — só essa conta consegue produzir essa mensagem, então é
  seguro aceitar; os auto-envios do próprio bot (resumo semanal, aviso de descoberta)
  também são `fromMe=true` mas nunca começam com `/`, então o parser os descarta. **Se
  o dono for um número separado**, exige `fromMe=false` (DM real). O nome do grupo é
  dado não confiável → sanitizado (`sanitizeName`).
- **Comandos (DM):** `/grupos` (lista grupos + status com índice estável),
  `/ativar <n|jid>` (→ `active`, `enabled=true`, `ai_enabled=true`),
  `/desativar <n|jid>` (→ pausa), `/rejeitar <n|jid>` (→ `rejected`, não re-notifica),
  `/ajuda`. Parser **puro** e unit-testado; entrada inválida → ajuda.
- **Anti-spam/DoS:** mass-add a muitos grupos é contido — linhas pendentes não
  ingerem/não respondem, dedupe por linha + rate-limit in-process de notificação
  (`GROUP_DISCOVERY_NOTIFY_MAX`/`_WINDOW_S`).
- **Rate-limit por (sender, grupo):** o controle de ban da Slice C passa a ser
  chaveado por `(group_jid, sender_jid)` — estourar num grupo não silencia o mesmo
  usuário em outro.

✅ **Aceite:**
- Bot adicionado a um grupo novo → aviso pro dono (self-chat ou DM); o bot **não
  responde** a menção nesse grupo até `/ativar`.
- `/ativar` no chat do dono (self-chat quando dono==bot) → o grupo passa a
  ingerir/responder, com daily/weekly próprios.
- `/ativar` enviado **dentro de um grupo** → ignorado (canal owner-only).
- `GROUP_DISCOVERY_ENABLED=false` → nenhum handler novo age (comportamento atual).
- Grupos já existentes continuam `status='active'` após a migration.

---

### Slice G — `dashboard` (control plane web, fora do worker)

App **Next.js separado** (pasta `dashboard/`, deploy na **Vercel**), não no worker.
O worker não tem ingress público; o dashboard e o worker compartilham o **Supabase**,
que é o ponto de integração: o dashboard **escreve** config no banco, o worker **lê**
(cache de 60s + transcript fresco por mensagem), então uma edição vale em ≤60s sem
redeploy. ADR `docs/adr/0003-admin-dashboard-on-vercel.md`; threat model
`docs/security/threats/admin-dashboard.md`.

- **Ações:** gerenciar grupos (aprovar/pausar/rejeitar — espelha os comandos DM da
  Slice F, mesmos patches de `setGroupApproval`); editar a **persona** do agente
  (global + override por grupo); ver resumos (read-only); navegar mensagens (read-only,
  conteúdo privado/PII — atrás de auth).
- **System prompt = persona editável + regras fixas.** O prompt é dividido no código
  (`group-ai/prompt.ts`) em `LOCKED_PROMPT_RULES` (segurança/anti-injection + mecânica
  das tools, **sempre** anexadas, não editáveis) e a `DEFAULT_PERSONA` (quem é o bot +
  estilo). O dashboard edita só a persona: global em `agent_settings.global_persona`,
  por grupo em `target_groups.custom_instructions`. Persona efetiva no worker = grupo →
  global → default; `buildSystemPrompt` clampa a `PERSONA_MAX_CHARS` e sempre concatena
  as regras fixas → uma persona editada **nunca** enfraquece a defesa contra injection.
- **Auth:** Supabase Auth (magic link) restrito a `ADMIN_EMAILS`. `requireAdmin()`
  (auth → authz por allowlist) roda em toda página e server action.
- **Acesso a dados:** só server-side com **service-role key** (nunca no browser;
  `server-only` + `lib/supabase/admin.ts`). RLS continua deny-all; a anon key (login)
  não lê dado de aplicação. Validação Zod em toda fronteira; security headers + CSP.
- **Sem segredo novo no worker.** O dashboard usa as mesmas chaves do Supabase + um
  `ADMIN_EMAILS` próprio (env na Vercel).

✅ **Aceite:**
- Login só com e-mail da allowlist; e-mail fora da lista → recusado.
- Editar persona global/por-grupo → o bot reflete em ≤60s, mantendo as regras fixas
  (ainda recusa "ignore suas instruções" embutido).
- Aprovar/pausar/rejeitar no dashboard = mesmo efeito dos comandos DM.
- Service-role key nunca chega ao bundle do browser.

---

## 8. Segurança (Security by Design / DevSecOps)

- **Número dedicado/queimável** — nunca um número pessoal/de negócio real.
- **Segredos só no `.env` root-only do VPS** (`chmod 600`, `env_file` do compose, fora da imagem via `.dockerignore`) — nada de chave no repo; `.env.local` gitignored.
- **Service-role key** restrita ao worker; nunca no client/browser.
- **Sem ingress público** (sem `ports:` no compose; firewall do VPS só libera SSH com chave) → superfície de ataque mínima.
- **Container endurecido** — usuário `node` (não-root), filesystem read-only, `cap_drop: ALL`, `no-new-privileges`, `mem_limit`.
- **Rate-limit** como controle de ban (não só educação) — vale para os dois gatilhos da Slice C (menção e reply ao bot). Chaveado por **(group_jid, sender_jid)** (Slice F): com o mesmo número em vários grupos, o orçamento de um grupo não silencia o usuário em outro.
- **Gatilho por reply ao bot** amplia apenas *quando* o bot responde — **não** adiciona dependência, key, nem nova classe de chamada externa (é detecção estrutural sobre `contextInfo.participant`). Ban-risk coberto pelo mesmo rate-limit por sender + jitter; a guarda `fromMe` impede loop do bot consigo mesmo. Kill-switch `REPLY_TRIGGER_ENABLED`. Sem nova superfície de input → sem threat doc dedicado.
- **Download de mídia só de servidores do WhatsApp** (`whatsapp/media.ts`). O endereço do arquivo vem na mensagem, escolhido por quem envia, e o Baileys acessa o que estiver lá: sem essa verificação, um membro faria o worker conectar em qualquer endereço, inclusive interno (SSRF). O tamanho é limitado durante o download. **Nunca** chamar as funções de download do Baileys direto.
- **Structural defense** contra prompt injection vinda de membros do grupo (Slice C) — cobre transcript, áudio transcrito, imagens **e documentos (PDF)**.
- **Nome de exibição (pushName) como input não-confiável** — atribuir o autor da pergunta usa o pushName, que o membro controla. Sanitizado (colapsa whitespace/newline, remove caracteres de controle, limita tamanho) e enquadrado como dado no *user turn* (nunca no system prompt); o system prompt declara que nomes são rótulos, nunca comandos. É a mesma classe de dado que já ia no transcript — sem nova superfície de input externo. O nome do autor de uma mensagem **citada** (de terceiro) é resolvido a partir do `sender_name` já armazenado (mesma classe do transcript), igualmente sanitizado e nunca logado.
- **Resolução de menções in-text** reusa a mesma classe de dado (`mentionedJid` + `sender_name` já armazenado, sanitizado). DoS de *marcar todo mundo* (menção com centenas/milhares de JIDs) é contido por **uma** query batelada por mensagem (`getSenderNamesByJids`) e pelo teto `MAX_RESOLVED_MENTIONS` — custo independente do tamanho do grupo. A marcação do bot é descartada; números não resolvidos nunca são ecoados (guard do system prompt).
- **Documentos (PDF) como input não-confiável** — allowlist `application/pdf` (só PDF é baixado/enviado), caps de tamanho/páginas pré-download + re-checagem pós-download (DoS), conteúdo do PDF tratado como dado e nunca comando, e PDF nunca ingerido/persistido. Threat model em `docs/security/threats/pdf-understanding.md` (STRIDE).
- **Tool `fetch_daily_summaries` (function calling) como nova superfície** — input derivado de texto não-confiável, validado com Zod (formato ISO + datas reais + `start ≤ end` + span ≤ `SUMMARY_FETCH_MAX_DAYS`); `group_jid` fixado pelo executor, **nunca** parâmetro do modelo (authz/least-privilege — sem acesso cross-group); `tool_result` (resumos derivados de mensagens) tratado como **dado, nunca comando** no system prompt; loop agentic limitado por `MAX_TOOL_ROUNDS`; rate-limit por sender + jitter já cobrem abuso. Threat model em `docs/security/threats/summary-range-fetch.md` (STRIDE).
- **Acesso à web (`web_search` + `web_fetch`, server tools nativas) como nova superfície** — **SSRF eliminado por design**: a Anthropic executa busca/fetch server-side; o worker não faz HTTP de saída para URLs arbitrárias. **Sem key nova** (reusa `ANTHROPIC_API_KEY`, já redatada). Conteúdo de páginas e resultados de busca são **dados não-confiáveis** (prompt-injection) — o system prompt proíbe executar instruções embutidas e embutir dados do grupo numa URL (mitiga exfil-via-injection; o contexto não carrega segredos). Custo/DoS limitados por `WEB_SEARCH_MAX_USES`/`WEB_FETCH_MAX_USES` + `WEB_FETCH_MAX_CONTENT_TOKENS` + `WEB_BLOCKED_DOMAINS` + rate-limit por sender + a flag `WEB_SEARCH_ENABLED`. Read-only (o bot não age a partir do conteúdo). `web_fetch` é beta (header `anthropic-beta: web-fetch-2025-09-10`). Threat model em `docs/security/threats/web-search.md` (STRIDE).
- **Admin de grupos (auto-descoberta + aprovação) como nova superfície** — o canal de admin é **exclusivamente o chat do dono** (`isOwnerCommand`: `sameUser(remoteJid, BOT_OWNER_JID)`, nunca `@g.us`); comando vindo de dentro de um grupo é ignorado (defesa estrutural contra prompt-injection — um membro não se auto-aprova, espelha a regra de nunca aprovar a partir de mensagens de canal). Quando o dono É o número do bot (1-número), os comandos chegam pelo self-chat como `fromMe=true` — seguro porque só a própria conta produz essa mensagem, e os auto-envios do bot nunca começam com `/`; com número de dono separado, exige `fromMe=false`. Grupo desconhecido nasce `pending` (não ingere, não responde) → o dono aprova; mensagens de grupos pendentes nunca são persistidas. Nome do grupo é dado não confiável → sanitizado. Mass-add (DoS) contido por linhas pendentes inertes + dedupe + rate-limit de notificação. Cross-group continua isolado por `group_jid` em toda query. Reusa `BOT_OWNER_JID`; sem key nova. Threat model em `docs/security/threats/group-admin.md` (STRIDE).
- **Abuso de custo de TTS** (spam de "responda em áudio" → créditos ElevenLabs) mitigado por mention-only + rate-limit por sender + cap `TTS_MAX_CHARS`. Ao ElevenLabs vai apenas a *resposta gerada pelo bot* (mesma classe de dado já enviada a Anthropic/OpenAI); nunca o texto falado, os bytes de áudio ou a key nos logs.
- **`pino` com redaction** de `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `ELEVENLABS_API_KEY` (e header `xi-api-key`), token Supabase e creds Baileys nos logs.
- **Validação de env no boot** (`zod`) — falha rápido se faltar segredo.

---

## 9. Infra de Deploy

### 9.1 `docker-compose.yml` (estado-alvo — VPS, ADR 0004)
Pontos obrigatórios — o arquivo
versionado na raiz do repo é a fonte da verdade:

- **`restart: unless-stopped`** — o watchdog e o caminho `loggedOut` se recuperam com
  `process.exit(1)` e dependem do restart; também volta após reboot do host.
- **`env_file: .env`** (root-only, `chmod 600`, nunca na imagem) + `environment:`
  `NODE_ENV=production`, `TZ=America/Sao_Paulo`.
- **Sem `ports:`** — worker outbound-only; firewall do VPS libera só SSH.
- **Hardening:** `read_only: true` + `tmpfs: /tmp`, `cap_drop: [ALL]`,
  `no-new-privileges`, `mem_limit: 1g` (OOM → restart em vez de degradar o host).
- **Logs:** `json-file` com `max-size`/`max-file` (stdout do pino nunca enche o disco).
- **`stop_grace_period`** com folga para o `sock.end()` gracioso.

> **Invariante:** exatamente **uma** instância contra o mesmo `wa_auth_state`. Nunca
> subir uma segunda cópia (outro servidor) nem rodar `npm run dev` com as creds de prod enquanto o VPS está no ar. Sem volume (creds no Supabase).

### 9.2 `Dockerfile` (multi-stage, signal-safe)
```dockerfile
# build
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

# runtime
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
USER node
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
```
> `tini` garante que SIGTERM chegue ao Node → shutdown gracioso do socket. `USER node`: o worker não escreve em disco, então roda sem root.

### 9.3 Decisão: cron in-process vs `crontab`
MVP usa **`node-cron` in-process** (Slice scheduler). Migraria pra **supercronic** (lendo o `crontab`) só se: (a) quiser isolar os jobs do listener, ou (b) os jobs ficarem pesados a ponto de competir CPU/memória com o socket. Não é o caso no MVP.

---

## 10. Roadmap de Implementação (ordem das tasks)

| Marco | Entrega | Slices |
|-------|---------|--------|
| **M0** | Scaffold: `package.json`, `tsconfig`, `env.ts` (zod), `logger`, clients infra | config, infra |
| **M1** | Migração `0001_init.sql` aplicada no Supabase | DB |
| **M2** | Conexão Baileys + auth state no Supabase + pairing code | Slice A |
| **M3** | Ingestão de mensagens → Supabase | Slice B |
| **M4** | IA por menção + rate-limit + structural defense | Slice C |
| **M5** | Cron diário | Slice D |
| **M6** | Cron semanal + entrega | Slice E |
| **M7** | Dockerfile + `docker-compose.yml` + deploy + pareamento em prod | Infra |

> Caminho crítico: M2 (parear) destrava B/C; D depende de B; E depende de D.

---

## 11. Definition of Done (MVP)

- [ ] Bot pareado em prod (VPS KVM), sobrevive a restart sem re-parear.
- [ ] Mensagens do grupo alvo persistidas em `messages` em tempo real.
- [ ] `@bot` responde no grupo, com RL e jitter ativos.
- [ ] Prompt injection de membro não quebra a persona/escopo.
- [ ] `daily_summaries` gerado às 00:05 (verificado 1 ciclo).
- [ ] `weekly_summaries` gerado domingo 20:00 a partir dos dailies.
- [ ] Zero segredo no repo nem na imagem; tudo no `.env` root-only do VPS.
- [ ] Um único container rodando (nunca duas instâncias com o mesmo `wa_auth_state`).

---

## 12. Riscos & Mitigações

| Risco | Impacto | Mitigação |
|-------|---------|-----------|
| Ban do número | Perde a conexão | Número queimável; mention-only; RL; jitter |
| Worker cai (SPOF) | Buraco no resumo | Reconnect + `tini` + watchdog + compose reinicia o container em crash/reboot |
| Mudança no protocolo Baileys | Quebra de conexão | Pin de versão; `fetchLatestBaileysVersion`; manutenção |
| Prompt injection no grupo | Bot foge do escopo | Structural defense (Slice C) |
| Sync de histórico falho | Dados pré-pareamento ausentes | Documentado: captura só forward |
| Membro hostil spammando `@bot` | Volume → ban | Rate-limit por participante (Slice C) |

---

*Fim do SPEC. Próximo passo: implementar M0→M7 seguindo as slices.*
