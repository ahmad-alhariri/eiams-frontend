import type { WarehouseInitializationStatus } from '@/modules/warehouse/types/warehouse.api-types'

/**
 * D-OPEN-02 (PRD §6.2, §6.4, §6.10, §6.12): an Opening document is a
 * one-time initialization operation, not a routine document type. Once a
 * warehouse carries an `Initialized` state row — whether it was initialized
 * with positive Opening movements or through the explicit zero-stock path —
 * a new Initial Opening document for that warehouse is refused.
 *
 * This module answers one question, in one place, for the draft form: does the
 * server-reported warehouse state stop the user from starting a new Opening
 * draft? The server stays authoritative either way — `OpeningSubmissionValidator`
 * refuses the submission and `OpeningPostingStrategy` refuses the post — so the
 * honest thing to do here is refuse early and say why, not to infer eligibility
 * the browser cannot know.
 *
 * `Reversed` also blocks: the backend submission validator rejects an Opening
 * draft for every state other than NotInitialized, including Reversed.
 */

/** True when the warehouse's reported state refuses a new Initial Opening document. */
export function blocksNewOpeningDocument(
  status: WarehouseInitializationStatus | undefined | null,
): boolean {
  return status === 'Initialized' || status === 'ZeroStock' || status === 'Reversed'
}

/**
 * Arabic explanation for the blocked action, or `null` when the form is not
 * blocked. The wording states the observed server state and its consequence;
 * it never claims a write was rejected, because none has been attempted.
 */
export function openingInitializationBlockMessageAr(
  status: WarehouseInitializationStatus | undefined | null,
): string | null {
  switch (status) {
    case 'Initialized':
      return 'سبق تهيئة هذا المستودع برصيد افتتاحي، لذلك لا يمكن إنشاء سند افتتاحي جديد. تُسجَّل تصحيحات الرصيد عبر مستند تسوية.'
    case 'ZeroStock':
      return 'سبق تهيئة هذا المستودع على أنه فارغ، لذلك لا يمكن إنشاء سند افتتاحي جديد.'
    case 'Reversed':
      return 'يوجد سند افتتاحي معكوس لهذا المستودع، ولا يمكن إنشاء سند افتتاحي جديد.'
    default:
      return null
  }
}
