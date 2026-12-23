/**
 * Liveness watchdog for the Baileys socket (SPEC Slice A).
 *
 * The reconnect loop is *close-driven*: it only reacts when `connection.update`
 * emits `close`. A socket can stop delivering events without ever emitting
 * `close`: the backoff never runs and the worker sits dead while the container
 * still looks healthy.
 *
 * Silence alone is NOT proof of death — a group can legitimately be quiet for
 * hours. So a stale timer only raises *suspicion*; an active round-trip to the
 * WhatsApp servers decides. Probe OK → alive, no restart.
 *
 * This module imports nothing on purpose: env and the logger are injected, so
 * the decision logic stays unit-testable without booting the env schema (same
 * convention as `mention.ts`).
 */

/** Minimal structured-logger surface — satisfied by a `pino` child logger. */
export interface WatchdogLogger {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
  fatal: (obj: object, msg: string) => void;
}

export type LivenessDecision =
  | { action: 'ok' }
  | { action: 'probe'; idleMs: number }
  | { action: 'restart'; idleMs: number };

export interface LivenessInput {
  now: number;
  lastEventAt: number;
  staleAfterMs: number;
  /** Consecutive failed probes so far. */
  probeFailures: number;
  maxProbeFailures: number;
}

/**
 * Pure decision: given how long the socket has been silent and how many probes
 * already failed, what should the runner do?
 *
 * - Traffic within the window → `ok`.
 * - Silent past the window, budget left → `probe` (verify before acting).
 * - Silent and the probe budget is exhausted → `restart` (exit; the container restart policy restarts it).
 */
export function decideLiveness(input: LivenessInput): LivenessDecision {
  const { now, lastEventAt, staleAfterMs, probeFailures, maxProbeFailures } = input;
  const idleMs = Math.max(0, now - lastEventAt);

  if (idleMs < staleAfterMs) return { action: 'ok' };
  if (probeFailures < maxProbeFailures) return { action: 'probe', idleMs };
  return { action: 'restart', idleMs };
}

export interface WatchdogDeps {
  /** Milliseconds-epoch of the last observed socket event. */
  lastEventAt: () => number;
  /**
   * Active round-trip to the WhatsApp servers. Resolves `true` when the socket
   * answered, `false`/throws when it did not.
   */
  probe: () => Promise<boolean>;
  /** Force the socket closed so the existing backoff path reconnects it. */
  forceReconnect: () => void;
  /** Terminate the process so the platform restarts it (docker compose: `restart: unless-stopped`). */
  exit: () => void;
  checkIntervalMs: number;
  staleAfterMs: number;
  maxProbeFailures: number;
  log: WatchdogLogger;
  /** Injected for tests; defaults to `Date.now`. */
  now?: () => number;
}

export interface Watchdog {
  stop: () => void;
}

/**
 * Start the periodic liveness check. Returns a handle whose `stop()` clears the
 * timer (called on graceful shutdown so the process can exit cleanly).
 */
export function startWatchdog(deps: WatchdogDeps): Watchdog {
  const now = deps.now ?? Date.now;
  const log = deps.log;
  let probeFailures = 0;
  let running = false;
  // A successful probe is proof of life just like an inbound event. Remembering
  // it keeps a genuinely quiet night from probing on every single tick (the
  // probe is a real query — ban hygiene matters here).
  let lastAliveAt = 0;

  const tick = async (): Promise<void> => {
    // A probe can outlive its interval; never overlap runs.
    if (running) return;
    running = true;
    try {
      const decision = decideLiveness({
        now: now(),
        lastEventAt: Math.max(deps.lastEventAt(), lastAliveAt),
        staleAfterMs: deps.staleAfterMs,
        probeFailures,
        maxProbeFailures: deps.maxProbeFailures,
      });

      if (decision.action === 'ok') {
        probeFailures = 0;
        return;
      }

      if (decision.action === 'restart') {
        log.fatal(
          { idleMs: decision.idleMs, probeFailures },
          'socket unrecoverable — exiting so the platform restarts the worker',
        );
        deps.exit();
        return;
      }

      log.warn({ idleMs: decision.idleMs, probeFailures }, 'socket silent — probing');
      let alive = false;
      try {
        alive = await deps.probe();
      } catch (err) {
        log.warn({ err }, 'liveness probe threw');
      }

      if (alive) {
        // Legitimate quiet period — the socket answered. Not a failure.
        probeFailures = 0;
        lastAliveAt = now();
        log.info({ idleMs: decision.idleMs }, 'liveness probe ok — socket alive');
        return;
      }

      probeFailures += 1;
      log.error(
        { idleMs: decision.idleMs, probeFailures, maxProbeFailures: deps.maxProbeFailures },
        'liveness probe failed — forcing reconnect',
      );
      deps.forceReconnect();
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), deps.checkIntervalMs);
  // Never hold the event loop open on account of the watchdog alone.
  timer.unref?.();

  log.info(
    {
      checkIntervalMs: deps.checkIntervalMs,
      staleAfterMs: deps.staleAfterMs,
      maxProbeFailures: deps.maxProbeFailures,
    },
    'liveness watchdog started',
  );

  return { stop: () => clearInterval(timer) };
}
