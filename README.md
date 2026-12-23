# whatsapp-group-ai-bot

Template for an always-on WhatsApp group bot powered by Claude. It joins your
groups as a linked device (via Baileys) and:

1. **answers when `@`-mentioned** or when someone replies to it, with the recent
   conversation as context;
2. understands **voice notes, images and PDFs**, can **answer in audio**, and can
   **search the web** or read a link when asked;
3. writes a **daily** summary (00:05) and a **weekly** summary (Sunday 20:00);
4. works in **several groups**, each with isolated memory, and stays silent in a
   new group until you approve it.

An optional **admin dashboard** (Next.js, in `dashboard/`) manages groups, edits the
bot's persona, and shows summaries.

> **Read this first**
>
> - This uses an **unofficial** WhatsApp client. That violates WhatsApp's terms and
>   the number **can be banned**. Use a dedicated number you can afford to lose.
> - The bot **stores group messages** in your database. Tell the members, and follow
>   the privacy law that applies to you (LGPD, GDPR).
> - Claude, OpenAI and ElevenLabs are **paid APIs**. Set spending limits.

## What you need

| Service | Used for | Required? |
|---|---|---|
| [Supabase](https://supabase.com) project | database and WhatsApp session | yes |
| [Anthropic](https://platform.claude.com) API key | replies, summaries, images, PDFs, web | yes |
| WhatsApp number | the bot | yes |
| OpenAI API key | transcribing voice notes | no: set `STT_ENABLED=false` |
| ElevenLabs API key + voice ID | answering in audio | no: set `TTS_ENABLED=false` |
| Linux VPS with Docker | running it 24/7 | for production |
| [Vercel](https://vercel.com) project | the dashboard | no |

Node.js 22+ is needed for local development.

## Quick start (local)

1. Click **Use this template** on GitHub, clone your copy, and run `npm ci`.
2. In the Supabase SQL editor, run **every** file in `db/migrations/`, in order
   (`0001` to `0005`).
3. Create your env file and fill in the keys. Every variable is explained inside it.

   ```bash
   cp .env.example .env.local
   ```

   - `AI_MODEL`, `SUMMARY_MODEL`, `WEEKLY_MODEL`: Claude model IDs, from the
     [models page](https://platform.claude.com/docs/en/about-claude/models/overview).
     A cheaper model is fine for the daily summary.
   - `WA_PHONE_NUMBER`: the bot's number, digits only, e.g. `5511999999999`.
   - `BOT_OWNER_JID`: your number as `5511999999999@s.whatsapp.net`. It may be the
     same number as the bot.

4. Run `npm run dev`. The first start logs an 8-digit **pairing code**. On the bot's
   phone: **Settings → Linked devices → Link a device → Link with phone number
   instead**.
5. Add the bot to a group and send a message there. The bot notifies the owner on
   WhatsApp. In that same chat (or in "Message yourself", if the owner and the bot
   share a number), send `/grupos`, then `/ativar 1`. Now mention the bot in the group.

**Run only one copy at a time.** Stop the local one before starting the server: two
copies fight over the same WhatsApp session.

## Going to production

- Worker on a VPS: [`docs/how-to/deploy.md`](./docs/how-to/deploy.md)
- Managing groups: [`docs/how-to/manage-groups.md`](./docs/how-to/manage-groups.md)
- Dashboard on Vercel: [`dashboard/README.md`](./dashboard/README.md)

## Make it yours

- **Personality:** edit the persona in the dashboard (global or per group, live in
  about 60 seconds), or change `DEFAULT_PERSONA` in `src/features/group-ai/prompt.ts`.
  The security rules are always added after it and can't be removed from the dashboard.
- **Language:** the bot speaks Brazilian Portuguese by default. Change the prompts
  (`src/features/*/prompt.ts`), `STT_LANGUAGE` and `TZ`.
- **Features:** each optional one has an `*_ENABLED` switch in the env file.
- **Working with Claude Code:** [`CLAUDE.md`](./CLAUDE.md) gives it the project rules.
  `.mcp.json` connects it to Supabase: export `SUPABASE_PROJECT_REF` first.

## How it is organized

```
src/
  config/      env validation (fails fast) and logger (redacts secrets)
  infra/       Supabase, Anthropic, OpenAI and ElevenLabs clients
  features/    one folder per feature: whatsapp, ingestion, group-ai,
               group-admin, daily-summary, weekly-summary
  scheduler/   the two cron jobs
dashboard/     admin web app (separate deploy)
db/migrations/ database schema, applied in order
docs/          decisions (adr/), guides (how-to/), threat models (security/)
SPEC.md        full specification (in Portuguese)
```

```bash
npm run typecheck   # strict TypeScript
npm test            # unit tests
npm run build       # compiles to dist/
```

## Security

- Secrets live only in `.env.local` (local) or a root-only `.env` (server). Both are
  gitignored and never enter the Docker image.
- The Supabase **service-role** key is server-side only, and row-level security
  denies everyone else.
- Group messages, files and web pages are treated as untrusted data, to resist
  prompt injection. Threat models are in `docs/security/threats/`.
- The worker opens no ports. Replies are rate-limited per person and slightly delayed.

## License

[MIT](./LICENSE)
