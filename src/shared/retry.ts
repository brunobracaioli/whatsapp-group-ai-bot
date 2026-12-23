import { logger } from '../config/logger.js';

const log = logger.child({ module: 'retry' });

export interface RetryOptions {
  retries: number;
  baseMs: number;
  maxMs: number;
  label: string;
}

/**
 * Run `fn`, retrying on rejection with exponential backoff + jitter. Used to
 * tolerate transient network/DNS failures during boot (e.g. the first Supabase
 * call before the host's egress is fully ready) instead of crashlooping.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === opts.retries) break;
      const backoff = Math.min(opts.baseMs * 2 ** attempt, opts.maxMs);
      const delay = backoff + Math.floor(Math.random() * 250);
      log.warn(
        { err, attempt: attempt + 1, retries: opts.retries, delay, label: opts.label },
        `${opts.label} failed — retrying`,
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}
