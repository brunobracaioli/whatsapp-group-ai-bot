# How-to: Deploy the worker on a VPS (e.g. Hostinger KVM) with Docker Compose

Runbook for running the worker on a single Linux VPS. Decision and rationale:
[ADR 0004](../adr/0004-host-on-vps-docker-compose.md). Target config: SPEC §9.

**Prerequisites:** any Linux VPS with Ubuntu LTS (the worker itself runs
comfortably in 512 MB; have 2 GB or more to build the image), your SSH public key,
**all** migrations in `db/migrations/` applied to Supabase in order, and the bot's
phone at hand for the first pairing.

> **One instance, always.** Exactly one worker may run against the same
> `wa_auth_state`. Two copies fight over the WhatsApp session and raise ban risk.
> Before the first start, make sure no other copy runs (another server, or
> `npm run dev` with production creds).

## 1. Harden the server (once)

1. **SSH by key only:** add your public key, then in `/etc/ssh/sshd_config` set
   `PasswordAuthentication no` and `PermitRootLogin prohibit-password` (or use a
   sudo user and `PermitRootLogin no`). Keep your current session open while
   you test a new one, so a mistake can't lock you out.
2. **Firewall:** allow inbound **SSH only** (your provider's firewall, e.g. hPanel on Hostinger, and/or
   `ufw allow OpenSSH && ufw enable`). The worker needs **no** open port: it
   only makes outbound connections.
3. **Automatic security updates:** `apt install unattended-upgrades` and
   `dpkg-reconfigure -plow unattended-upgrades`.
4. **Take a snapshot** in your provider's panel before going live.

## 2. Install Docker (skip if the OS template already has it)

```bash
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker      # so the worker comes back after a reboot
docker compose version
```

## 3. Get the code onto the server

Use a **read-only deploy key** for the repository (GitHub → Settings → Deploy
keys), not your personal key:

```bash
git clone git@github.com:<owner>/<repo>.git /opt/whatsapp-group-ai-bot
cd /opt/whatsapp-group-ai-bot
```

## 4. Create the secrets file

```bash
cp .env.example .env
nano .env          # fill in the real values
chmod 600 .env     # readable by root only
```

Same keys as local `.env.local` (`ANTHROPIC_API_KEY`, `SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `WA_PHONE_NUMBER`, `BOT_OWNER_JID`, models, and the
optional OpenAI/ElevenLabs keys). `NODE_ENV` and `TZ` are set in
`docker-compose.yml`. Behaviour knobs have defaults in `src/config/env.ts`.

- `.env` is gitignored and excluded from the image by `.dockerignore`: it
  only exists on this server.
- Compose reads quoted values like dotenv. If a value contains `$`, wrap it
  in **single** quotes so it isn't interpolated.

## 5. Start

```bash
docker compose up -d --build
docker compose logs -f worker
```

- **First time (empty `wa_auth_state`):** the logs show an 8-digit pairing code.
- **Existing session** (the auth state is already in Supabase, e.g. moving to a
  new server): the worker reconnects with **no re-pairing**.

```bash
docker compose logs worker | grep -i "PAIRING CODE"
```

On the burner phone: **WhatsApp → Settings → Linked devices → Link a device →
Link with phone number instead** → enter the code. The creds are then
persisted to Supabase.

## 6. Verify

- `docker compose ps` → `worker` is `running`, not restarting in a loop.
- Send a text in an active group → a row appears in `messages` within seconds.
- `@`-mention the bot → it replies after the 1–4s jitter.
- Ask the bot for an **audio** reply → a voice note arrives. This exercises the
  read-only filesystem: Baileys writes outgoing media to the `/tmp` tmpfs.
- Groups/onboarding: see [manage-groups.md](manage-groups.md) (`/grupos`, `/ativar <n>`).
- Daily summary 00:05 and weekly Sunday 20:00 (America/Sao_Paulo).
- Reboot test (optional): `reboot`, then confirm the container came back on its own.

## Redeploy after a code change

```bash
cd /opt/whatsapp-group-ai-bot
git pull
docker compose up -d --build     # rebuilds, then replaces the container gracefully
docker image prune -f            # drop old image layers
```

To change only a secret, edit `.env` and run `docker compose up -d` (recreates
the container; no rebuild).

## Day-to-day commands

| Task | Command |
|---|---|
| Follow logs | `docker compose logs -f worker` |
| Restart | `docker compose restart worker` |
| Stop (graceful, `sock.end()`) | `docker compose down` |
| Resource use | `docker stats whatsapp-group-ai-bot` |

## Recovery: device logged out

If WhatsApp unlinks the device (`loggedOut`), the worker wipes `wa_auth_state`
and exits. Docker restarts it and it logs a fresh pairing code: repeat the
pairing step in section 5. The code never calls `logout()`, only `sock.end()`,
so ordinary restarts never require re-pairing.
