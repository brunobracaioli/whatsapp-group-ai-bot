'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { setGlobalPersona, setGroupPersona } from '@/lib/queries';
import { groupJidSchema, personaSchema } from '@/lib/validation';

/** Save (or clear, when blank) the GLOBAL persona. */
export async function saveGlobalPersonaAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const persona = personaSchema.parse(formData.get('persona') ?? '');
  await setGlobalPersona(persona);
  revalidatePath('/prompt');
  revalidatePath('/');
}

/** Save (or clear, when blank → falls back to global/default) a GROUP persona. */
export async function saveGroupPersonaAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const groupJid = groupJidSchema.parse(formData.get('group_jid'));
  const persona = personaSchema.parse(formData.get('persona') ?? '');
  await setGroupPersona(groupJid, persona);
  revalidatePath('/prompt');
  revalidatePath('/');
}
