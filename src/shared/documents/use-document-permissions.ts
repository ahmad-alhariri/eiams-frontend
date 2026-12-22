import { useCallback, useMemo } from 'react'

import type { PermissionCode } from '@/config/permissions'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import {
  DOCUMENT_ACTION_TYPES,
  type DocumentActionType,
} from '@/shared/documents/types/document-action.types'
import type { DocumentType } from '@/shared/documents/types/document-wire.types'

/**
 * Canonical action → permission enforcement mapping (D-RBAC-01). Mirrors the
 * .NET backend vocabulary: each lifecycle action the server can authorize is
 * additionally gated by exactly one effective session permission code.
 * Attachment mutations share the update capability with document editing.
 *
 * The single opt-in exception is FQ12's Transfer Post: a Transfer document is
 * also postable under `document.transfer.post` (see
 * {@link TRANSFER_POST_PERMISSION_CODE}); every other action/type pair keeps
 * exactly this mapping.
 */
export const ACTION_PERMISSION_CODES: Readonly<Record<DocumentActionType, PermissionCode>> = {
  Edit: 'document.update',
  Submit: 'document.submit',
  Post: 'document.post',
  Reject: 'document.reject',
  Revise: 'document.revise',
  Cancel: 'document.cancel',
  Reverse: 'document.reverse',
  UploadAttachment: 'document.update',
  DeleteAttachment: 'document.update',
}

/** Resolves the defence-in-depth permission code enforced for an action. */
export function getActionPermissionCode(action: DocumentActionType): PermissionCode {
  return ACTION_PERMISSION_CODES[action]
}

/**
 * FQ12 opt-in Site approval code for transfers. It is checked IN ADDITION to
 * the generic mapping above, only for `Post` on a Transfer document; it never
 * replaces `document.post` and never applies to reversals.
 */
export const TRANSFER_POST_PERMISSION_CODE: PermissionCode = 'document.transfer.post'

export interface DocumentLifecyclePermissions {
  /** Coarse gate for the whole lifecycle bar / detail page. */
  canView: boolean
  /** Stable predicate: whether the active scope may execute this action. */
  isActionPermitted: (action: DocumentActionType) => boolean
  /** The set of actions the active scope may execute, for bulk checks. */
  permittedActions: ReadonlySet<DocumentActionType>
}

/**
 * Defence-in-depth permission controller for the document lifecycle action
 * bar. The server-authoritative `DocumentPolicy` (presentation, blockers,
 * confirmation) remains the primary decision source; this layer only mirrors
 * the session scope's effective permissions so unauthorized actions are never
 * rendered — the same visibility contract the server enforces with `Hidden`.
 *
 * `documentType` is the loaded document's server type (omit it while the
 * detail read is pending, or when no document is involved). It exists for the
 * FQ12 Transfer opt-in: a normal Transfer may be posted with
 * `document.transfer.post` as well as `document.post`, mirroring the backend
 * policy. Every other type keeps the exact `document.post` gate.
 */
export function useDocumentLifecyclePermissions(
  documentType?: DocumentType | null,
): DocumentLifecyclePermissions {
  const { has } = usePermission()

  const canView = has('document.view')
  const isTransfer = documentType === 'Transfer'

  const isActionPermitted = useCallback(
    (action: DocumentActionType): boolean => {
      if (!canView) {
        return false
      }
      if (action === 'Post' && isTransfer && has(TRANSFER_POST_PERMISSION_CODE)) {
        return true
      }
      return has(ACTION_PERMISSION_CODES[action])
    },
    [canView, has, isTransfer],
  )

  const permittedActions = useMemo<ReadonlySet<DocumentActionType>>(() => {
    const permitted = new Set<DocumentActionType>()
    for (const action of DOCUMENT_ACTION_TYPES) {
      if (isActionPermitted(action)) {
        permitted.add(action)
      }
    }
    return permitted
  }, [isActionPermitted])

  return { canView, isActionPermitted, permittedActions }
}
