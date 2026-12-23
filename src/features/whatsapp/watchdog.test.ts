import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideLiveness, startWatchdog, type WatchdogLogger } from './watchdog.js';

/** Silent logger — these tests assert behaviour, not log output. */
const silentLog: WatchdogLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

const STALE_MS = 900_000; // 15 min
const MAX_FAILURES = 3;

function decide(overrides: Partial<Parameters<typeof decideLiveness>[0]> = {}) {
  return decideLiveness({
    now: 1_000_000,
    lastEventAt: 1_000_000,
    staleAfterMs: STALE_MS,
    probeFailures: 0,
    maxProbeFailures: MAX_FAILURES,
    ...overrides,
  });
}

// --- decideLiveness (pure) ---

test('decideLiveness: recent traffic is ok', () => {
  assert.deepEqual(decide({ lastEventAt: 1_000_000 - 1000 }), { action: 'ok' });
});

test('decideLiveness: just under the stale window is still ok', () => {
  assert.deepEqual(decide({ lastEventAt: 1_000_000 - (STALE_MS - 1) }), { action: 'ok' });
});

test('decideLiveness: exactly at the stale window probes', () => {
  assert.deepEqual(decide({ lastEventAt: 1_000_000 - STALE_MS }), {
    action: 'probe',
    idleMs: STALE_MS,
  });
});

test('decideLiveness: silent past the window probes before acting', () => {
  const decision = decide({ lastEventAt: 1_000_000 - STALE_MS * 2 });
  assert.equal(decision.action, 'probe');
});

test('decideLiveness: restarts only once the probe budget is exhausted', () => {
  const stale = { lastEventAt: 1_000_000 - STALE_MS * 2 };
  assert.equal(decide({ ...stale, probeFailures: MAX_FAILURES - 1 }).action, 'probe');
  assert.equal(decide({ ...stale, probeFailures: MAX_FAILURES }).action, 'restart');
});

test('decideLiveness: failed probes never restart while traffic is flowing', () => {
  // Guards the ordering: liveness wins over a stale failure counter.
  assert.deepEqual(decide({ probeFailures: MAX_FAILURES + 99 }), { action: 'ok' });
});

test('decideLiveness: a clock that jumps backwards clamps idle to zero', () => {
  assert.deepEqual(decide({ lastEventAt: 1_000_000 + 5000 }), { action: 'ok' });
});

// --- startWatchdog (runner, injected clock — no timers awaited) ---

interface Harness {
  ticks: () => Promise<void>;
  stop: () => void;
  calls: { probe: number; reconnect: number; exit: number };
  setIdle: (ms: number) => void;
  setProbeResult: (r: boolean | 'throw') => void;
}

/**
 * Drives the watchdog deterministically: a fake clock plus a captured
 * `setInterval` callback, so no real time passes and nothing is flaky.
 */
function harness(): Harness {
  const calls = { probe: 0, reconnect: 0, exit: 0 };
  let idleMs = 0;
  let probeResult: boolean | 'throw' = true;
  const now = 5_000_000;

  const realSetInterval = globalThis.setInterval;
  let tick: (() => void) | undefined;
  // Capture the scheduled callback instead of letting it run on a timer.
  globalThis.setInterval = ((fn: () => void) => {
    tick = fn;
    return { unref: () => undefined } as unknown as NodeJS.Timeout;
  }) as typeof globalThis.setInterval;

  const wd = startWatchdog({
    lastEventAt: () => now - idleMs,
    probe: async () => {
      calls.probe += 1;
      if (probeResult === 'throw') throw new Error('socket gone');
      return probeResult;
    },
    forceReconnect: () => {
      calls.reconnect += 1;
    },
    exit: () => {
      calls.exit += 1;
    },
    checkIntervalMs: 60_000,
    staleAfterMs: STALE_MS,
    maxProbeFailures: MAX_FAILURES,
    log: silentLog,
    now: () => now,
  });

  globalThis.setInterval = realSetInterval;

  return {
    // The tick body is async; awaiting a macrotask lets it settle.
    ticks: async () => {
      tick?.();
      await new Promise((r) => setImmediate(r));
    },
    stop: () => wd.stop(),
    calls,
    setIdle: (ms) => {
      idleMs = ms;
    },
    setProbeResult: (r) => {
      probeResult = r;
    },
  };
}

test('startWatchdog: a busy socket never probes', async () => {
  const h = harness();
  h.setIdle(1000);
  await h.ticks();
  assert.equal(h.calls.probe, 0);
  assert.equal(h.calls.reconnect, 0);
  assert.equal(h.calls.exit, 0);
  h.stop();
});

test('startWatchdog: a quiet but ALIVE socket probes once and does not restart', async () => {
  const h = harness();
  h.setIdle(STALE_MS * 2);
  h.setProbeResult(true);
  await h.ticks();
  await h.ticks();
  await h.ticks();
  // A successful probe counts as proof of life, so the quiet period does not
  // re-probe every tick — that would hammer the server on a quiet night.
  assert.equal(h.calls.probe, 1, 'a successful probe is remembered');
  assert.equal(h.calls.reconnect, 0, 'a successful probe must never reconnect');
  assert.equal(h.calls.exit, 0);
  h.stop();
});

test('startWatchdog: a dead socket forces reconnect, then exits once the budget runs out', async () => {
  const h = harness();
  h.setIdle(STALE_MS * 2);
  h.setProbeResult(false);

  for (let i = 0; i < MAX_FAILURES; i += 1) await h.ticks();
  assert.equal(h.calls.probe, MAX_FAILURES);
  assert.equal(h.calls.reconnect, MAX_FAILURES, 'each failed probe forces a reconnect');
  assert.equal(h.calls.exit, 0, 'no exit while the budget lasts');

  await h.ticks();
  assert.equal(h.calls.exit, 1, 'budget exhausted → exit so the platform restarts');
  h.stop();
});

test('startWatchdog: a throwing probe counts as a failure, not a crash', async () => {
  const h = harness();
  h.setIdle(STALE_MS * 2);
  h.setProbeResult('throw');
  await h.ticks();
  assert.equal(h.calls.reconnect, 1);
  assert.equal(h.calls.exit, 0);
  h.stop();
});

test('startWatchdog: traffic returning resets the failure budget', async () => {
  const h = harness();
  h.setIdle(STALE_MS * 2);
  h.setProbeResult(false);
  await h.ticks();
  await h.ticks();
  assert.equal(h.calls.reconnect, 2);

  // Socket recovers — events flow again.
  h.setIdle(0);
  await h.ticks();

  // Goes silent again: the counter restarted, so it probes rather than exiting.
  h.setIdle(STALE_MS * 2);
  await h.ticks();
  assert.equal(h.calls.exit, 0, 'a recovered socket must not inherit old failures');
  assert.equal(h.calls.reconnect, 3);
  h.stop();
});
