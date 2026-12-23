'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { setGroupApproval } from '@/lib/queries';
import { approvalSchema, groupJidSchema } from '@/lib/validation';

/**
 * Apply an owner decision to a group (approve / disable / reject). Auth → authz
 * (requireAdmin) → validate (Zod) → act. Mirrors the worker's DM commands.
 */
export async function updateGroupApprovalAction(formData: FormData): Promise<void> {
  await requireAdmin();

  const groupJid = groupJidSchema.parse(formData.get('group_jid'));
  const approval = approvalSchema.parse(formData.get('approval'));

  await setGroupApproval(groupJid, approval);
  revalidatePath('/');
}
