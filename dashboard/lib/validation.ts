import { z } from 'zod';
import { PERSONA_MAX_CHARS } from './constants';

/** A WhatsApp group JID — structural check (defense at the boundary). */
export const groupJidSchema = z
  .string()
  .min(5)
  .max(128)
  .regex(/@g\.us$/, 'must be a WhatsApp group JID (…@g.us)');

/** Owner decision applied to a group — mirrors the worker's GroupApproval. */
export const approvalSchema = z.enum(['active', 'disabled', 'rejected']);

/**
 * A persona value from the editor. Empty/whitespace → null (clears the override,
 * falling back to the global persona / code default). Length-capped to match the
 * worker, which also clamps defensively.
 */
export const personaSchema = z
  .string()
  .max(PERSONA_MAX_CHARS, `máximo de ${PERSONA_MAX_CHARS} caracteres`)
  .transform((v) => {
    const t = v.trim();
    return t.length === 0 ? null : t;
  });

/** 1-based page number for the messages browser. */
export const pageSchema = z.coerce.number().int().min(1).max(10_000).default(1);
