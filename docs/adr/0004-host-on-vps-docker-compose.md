# 4. Host the worker on a single VPS with Docker Compose

## Status

Accepted

## Context

The worker is one long-lived Node process holding a WhatsApp socket. It cannot
scale to zero, needs no inbound traffic, and runs comfortably in 512 MB of RAM.
Whatever hosts it must provide:

1. **Restart on exit.** The liveness watchdog and the `loggedOut` path both
   recover by calling `process.exit(1)` and expecting a restart (SPEC Slice A).
2. **Secret injection** outside the image and the repository.
3. **Exactly one instance.** Two workers sharing the same `wa_auth_state` fight
   over the WhatsApp linked-device session.
4. **No public ingress.**

## Decision

Run the image on a single Linux VPS with **Docker Compose**. The docs use a
Hostinger KVM as the example; any VPS with Docker works, and nothing in the code
depends on the provider.

| Need | How |
|---|---|
| Build + run | `docker compose up -d --build` from the repo checkout |
| Restart on exit | `restart: unless-stopped`, with the Docker service enabled at boot |
| Secrets | Root-only `.env` (`chmod 600`) via `env_file:`; `.dockerignore` keeps it out of the image |
| One instance | One compose service with a fixed `container_name` |
| Bounded logs | `json-file` driver with `max-size`/`max-file` |
| No ingress | No `ports:`, and a host firewall that allows inbound SSH only |

The container runs as the unprivileged `node` user, with a read-only root
filesystem (`/tmp` is a tmpfs, needed for outgoing media), `cap_drop: ALL` and
`no-new-privileges`. `mem_limit: 1g` turns a slow leak into an OOM-kill and
restart instead of degrading the host.

## Consequences

- **Positive:** flat cost, full control of the runtime, no provider lock-in. The
  auth state lives in Supabase, so moving to another server needs no re-pairing.
- **You own the host:** OS updates, Docker upgrades, SSH hardening, firewall.
- **Deploys are an SSH step** until you add a CI pipeline that publishes an image.
- **No external liveness signal.** The in-process watchdog covers a dead socket,
  not the VPS itself going down. An outbound dead-man's-switch heartbeat is a
  sensible follow-up.
- **The single-instance rule is procedural.** Never start a second copy (another
  server, or `npm run dev` with production creds) while the worker is running.
