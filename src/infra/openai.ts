import OpenAI from 'openai';
import { env } from '../config/env.js';

/**
 * OpenAI client (SPEC §7) — speech-to-text for inbound voice notes.
 *
 * Null when no key is configured: with `STT_ENABLED=false` the worker boots
 * without a key (the env transform only requires one when STT is on), so the
 * transcription path must guard on this being non-null.
 */
export const openai = env.OPENAI_API_KEY ? new OpenAI({ apiKey: env.OPENAI_API_KEY }) : null;
