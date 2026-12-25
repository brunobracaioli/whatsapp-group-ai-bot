import type { AuthenticationCreds } from '@whiskeysockets/baileys';

/**
 * One pairing code per socket. Every `requestPairingCode` call invalidates the
 * previous code, and `qr` refreshes after 60s and then every 20s, so requesting
 * on each `qr` leaves the user typing a dead code.
 */
export interface PairingGate {
  tryAcquire(): boolean;
  /** Give the slot back after a failed request, so the next `qr` retries. */
  release(): void;
}

export function createPairingGate(): PairingGate {
  let taken = false;
  return {
    tryAcquire: () => {
      if (taken) return false;
      taken = true;
      return true;
    },
    release: () => {
      taken = false;
    },
  };
}

/**
 * Undo a pairing that never completed. Requesting a code already sets `creds.me`,
 * and typing a stale code sets `registered`, but only a confirmed pairing sets
 * `account`. Baileys logs in whenever `me` exists, so without this reset the next
 * socket logs in as an unknown device instead of offering a new code.
 * Returns whether anything was reset.
 */
export function resetUnfinishedPairing(creds: AuthenticationCreds): boolean {
  if (creds.account || (!creds.me && !creds.registered)) return false;
  delete creds.me;
  creds.pairingCode = undefined;
  creds.registered = false;
  return true;
}
