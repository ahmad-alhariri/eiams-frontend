import { useMutation, type UseMutationResult } from '@tanstack/react-query'

import { documentService } from '@/shared/documents/document-transport'
import { useInvalidateDocumentDetail } from '@/shared/documents/use-document-queries'
import type { UpsertTransferInfoRequest } from '@/shared/documents/types/document-wire.types'

/**
 * Writes the TransferInfo petal (destination + reason) of an existing
 * Transfer Draft through `PUT /warehouse-documents/{documentId}/transfer-info`.
 *
 * The server owns the Draft-only, type, source/destination, capability and
 * transfer-policy guards (`UpsertTransferInfoCommandHandler`), so this hook
 * keeps no status guard of its own — exactly like the paper-reference write.
 *
 * On success the scoped document-detail branch is invalidated: its prefix
 * covers the detail read, the policy and the document-scoped transfer
 * destinations, so the picker re-reads the server-authorized list under the
 * new version. On failure nothing is patched locally (D-LIFE-01); the caller
 * renders the Arabic error and routes a concurrent-edit 409 to its
 * conflict-recovery entry point.
 */
export function useUpsertTransferInfoMutation(
  documentId: string | null,
): UseMutationResult<void, Error, UpsertTransferInfoRequest> {
  const invalidateDetail = useInvalidateDocumentDetail()

  return useMutation<void, Error, UpsertTransferInfoRequest>({
    mutationFn: (request) => {
      if (documentId === null) {
        return Promise.reject(new Error('documentId is required'))
      }
      return documentService.upsertTransferInfo(documentId, request)
    },
    onSuccess: () => {
      if (documentId === null) {
        return
      }
      void invalidateDetail(documentId)
    },
  })
}
