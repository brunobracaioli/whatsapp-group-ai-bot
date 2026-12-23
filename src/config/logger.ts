import { pino, stdSerializers, type Logger } from 'pino';
import { env } from './env.js';

/**
 * Structured JSON logger (SPEC §8). This is a real pino instance — Baileys
 * calls `logger.child(...)` internally, so it must not be a wrapped facade.
 *
 * Redaction covers secret-bearing fields so credentials never reach stdout,
 * including Baileys auth artifacts that may appear in debug objects.
 */

const redactPaths = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'ELEVENLABS_API_KEY',
  'xi-api-key',
  'headers.xi-api-key',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SECRET_KEY',
  'apiKey',
  'token',
  'authorization',
  'headers.authorization',
  // Baileys credential material that can surface in debug payloads.
  'creds',
  '*.creds',
  'creds.noiseKey',
  'creds.signedIdentityKey',
  'creds.signedPreKey',
  'value.creds',
];

const isProd = env.NODE_ENV === 'production';

export const logger: Logger = pino({
  level: env.LOG_LEVEL,
  redact: { paths: redactPaths, censor: '[redacted]' },
  base: { service: 'whatsapp-group-ai-bot' },
  timestamp: pino.stdTimeFunctions.isoTime,
  // errWithCause serializes the full Error cause chain (e.g. undici fetch cause).
  serializers: { err: stdSerializers.errWithCause },
  ...(isProd
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
        },
      }),
});
