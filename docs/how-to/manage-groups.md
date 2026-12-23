# How to add and manage groups

The bot uses **one WhatsApp number across many groups**, each with fully isolated
memory (its own recent-message context and its own daily/weekly summaries — they
never mix). A new group is **inert until you approve it**: the bot will not read
or answer there until you say so. This guide is for the **owner**.

> Background and rationale: ADR `docs/adr/0002-multi-group-owner-approved-onboarding.md`.
> Spec: SPEC §7 Slice F. Threat model: `docs/security/threats/group-admin.md`.

> **Two ways to manage groups:** the WhatsApp self-chat commands below, **or** the
> web dashboard (Slice G — `dashboard/`, on Vercel) which does the same actions plus
> editing the agent persona. They write the same database, so use whichever is handy.
> Dashboard details: [Managing via the dashboard](#managing-via-the-dashboard).

## Where you give commands

All admin commands are typed in the **bot's own chat** — in the current setup the
owner is the bot's number, so this is the **"Mensagens para mim mesmo" / "Message
yourself"** chat on the bot's phone (the same place the weekly summary arrives).

A command typed **inside a group is ignored on purpose** — that prevents anyone in
a group from enabling the bot without you.

## Add the bot to a new group

1. Add the bot's number to the group as a normal participant (in WhatsApp).
2. Nothing happens yet — the bot stays **pending** (it does not read or reply).
3. When someone sends the **first message** in that group, the bot registers it as
   pending and sends you a notice in the self-chat:

   > 🔔 Fui adicionado a um grupo novo: *Nome do grupo*. Ainda NÃO estou ativo…

   (If you don't see the notice, just send `/grupos` — it lists every known group.)

## Approve (or reject) it

In the self-chat:

1. `/grupos` — lists all groups with a number and status, e.g.

   ```
   Grupos:
   1. Grupo Teste — ✅ ativo
   2. Grupo da Comunidade — ⏳ pendente

   Use /ativar <n>, /desativar <n> ou /rejeitar <n>.
   ```

2. `/ativar 2` — activates group #2. The bot replies:

   > Grupo *Grupo da Comunidade* ativado ✅

3. Now mention `@bot` in that group and it answers — with context and summaries
   scoped only to that group.

## Command reference

All in the bot's self-chat. `<n>` is the number shown by `/grupos`; you can also
pass the full group JID (e.g. `/ativar 120363…@g.us`).

| Command | Effect |
|---|---|
| `/grupos` | List all known groups with status. |
| `/ativar <n\|jid>` | Activate a group (ingest + answer). |
| `/desativar <n\|jid>` | Pause a group (stop ingesting/answering; keep its data). |
| `/rejeitar <n\|jid>` | Reject a group (stays off; the bot won't re-notify). |
| `/ajuda` | Show the command help. |

### Status meanings

- **⏳ pendente** — discovered, awaiting your decision. Not ingested, no replies.
- **✅ ativo** — `enabled` + `ai_enabled`: ingests messages and answers on mention.
- **⏸️ pausado** — approved before but currently disabled (`/desativar`).
- **🚫 rejeitado** — you rejected it; it won't be re-announced.

## Good to know

- **A few seconds of delay before a reply is normal** — it's the intentional 1–4s
  anti-ban jitter (`REPLY_JITTER_MIN/MAX_MS`) plus the model's thinking time, not a
  bug. Don't set the jitter to zero (instant + high volume is the pattern most
  likely to get the number banned).
- **Isolation is automatic.** Each group's conversation, daily summary, and weekly
  summary are scoped to that group; the bot never mixes them, and it cannot read
  another group's summaries even if asked.
- **Rate limit is per group.** A member hitting the per-minute reply cap in one
  group is not silenced in another.
- **Kill switch.** To disable discovery *and* the admin channel entirely:
  set `GROUP_DISCOVERY_ENABLED=false` in the VPS `.env` and run `docker compose up -d` (restarts the
  container, no rebuild). Set back to `true` to re-enable.
- **Privacy.** Messages from a pending/rejected group are never stored.

## Managing via the dashboard

The web dashboard (`dashboard/`, deployed on Vercel) is an alternative to the
self-chat commands and the **only** way to edit the agent's persona. It talks to the
same Supabase database the worker uses, so every change here takes effect on the bot
**within ~60s** (the worker's config cache) — no redeploy. See ADR
`docs/adr/0003-admin-dashboard-on-vercel.md` and the dashboard `README.md`.

- **Login.** Open the Vercel URL and sign in with your allowlisted e-mail (magic
  link). Only e-mails in `ADMIN_EMAILS` can enter.
- **Grupos.** Lists every group with status, message count, and last activity. The
  buttons **Aprovar / Ativar**, **Pausar**, **Rejeitar** are exactly the
  `/ativar`, `/desativar`, `/rejeitar` commands.
- **System prompt.** Edit the **persona** (who the bot is + tone): a **global**
  default for all groups, and an optional **per-group** override. The security and
  tool-usage rules are fixed in code and shown read-only — you can't remove them.
  Blank persona = back to default. Effective persona = group override → global →
  code default.
- **Resumos / Mensagens.** Read-only views of a group's summaries and transcript.
  The messages view shows private content — admin-only.

## Troubleshooting

- **`/grupos` does nothing.** Make sure you're typing in the bot's **self-chat**
  ("Mensagens para mim mesmo"), from the bot's phone — not in a group, and not from
  a different number. (The self-chat is recognized by the bot's own identity,
  including its `@lid` — see ADR 0002 for the v7 detail.)
- **The bot doesn't answer in an active group.** It only answers when
  **mentioned** (`@bot`) or when someone **replies to one of its messages**, and
  the group must be `✅ ativo` (check with `/grupos`).
- **No discovery notice.** Discovery fires on the **first message** in the new
  group. Send any message there, or just run `/grupos`.
