import { useMutation } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { PendingAttachmentUpload } from '@/shared/documents/attachment-panel'
import {
  attachmentService,
  type AttachmentType,
} from '@/shared/documents/document-attachment-service'
import { documentService } from '@/shared/documents/document-transport'
import type {
  DocumentAttachmentResponse,
  WarehouseDocumentDetails,
} from '@/shared/documents/types/document-wire.types'
import {
  useDocumentDetailQuery,
  useInvalidateDocumentDetail,
} from '@/shared/documents/use-document-queries'
import { normalizeApiError } from '@/shared/services/api-error'
import { isConflictError } from '@/shared/services/mutation-safety'

const EMPTY_ATTACHMENTS: readonly DocumentAttachmentResponse[] = []

/**
 * Arabic feedback for a failed attachment mutation: the server's own
 * `detailAr` when the problem carries one, otherwise the generic `titleAr`
 * (e24-t10 / B2). The previous code kept only `titleAr`, so the specific
 * Arabic reason the server sent — "another user edited this document", for
 * example — was discarded and the user saw a bare "the data changed".
 * Nothing is invented here: a problem with no `detailAr` still renders
 * `titleAr`, which is the contract's own sentence.
 */
function attachmentErrorMessageAr(error: unknown): string {
  const apiError = normalizeApiError(error)
  return apiError.detailAr ?? apiError.titleAr
}

/** One file waiting for (or holding) the single upload slot. */
interface QueuedUpload {
  file: File
  attachmentType: AttachmentType
}

/**
 * Panel-compatible manager shape produced by `useDocumentAttachmentManager`.
 * The plain state (state updates for pending rows) is ours; every server
 * read/write flows through the detail query and the attachment mutations.
 */
export interface DocumentAttachmentManager {
  attachments: readonly DocumentAttachmentResponse[]
  pendingUploads: readonly PendingAttachmentUpload[]
  onUpload: (files: File[], attachmentType: AttachmentType) => void
  onRemove: (attachment: DocumentAttachmentResponse) => void
  onCancelPending: (file: File) => void
  isUploading: boolean
  uploadError: string | null
  /**
   * NOTE: there is deliberately no `policy` member. The signed-original gate is
   * SERVER-AUTHORITATIVE (D-ATT-01) and lives on the policy projection, which is a
   * separate read: `WarehouseDocumentDetails` carries no embedded policy. The
   * detail page passes the policy it already fetched straight to the panel.
   */
  readOnly: boolean
  disabled: boolean
  /**
   * Arabic message of the most recent failed delete, preferring the server's
   * `detailAr`. Surfaced to the caller, which renders it in the panel's
   * `role="alert"` region (e24-t10 / B1). A 409 additionally refetches the
   * scoped detail/policy/attachments branch, so a stale rowVersion or policy
   * cannot be re-submitted against a document the panel is still describing.
   */
  deleteError: string | null
}

function isUploadable(document: WarehouseDocumentDetails | undefined): boolean {
  return document?.documentStatus === 'Draft'
}

/**
 * Integrates the presentational `AttachmentPanel` with the document engine:
 * owns pending-upload rows, runs the upload/delete mutations against the
 * contract endpoints, keeps the detail query fresh, and derives the policy
 * slice and mutable-window flags from the loaded document.
 *
 * Pending rows are keyed by `File` object identity: a retry passes the same
 * `pending.file` reference back through `onUpload`, so the existing failed
 * entry is reused instead of duplicated. Mutations are gated on a loaded
 * Draft document; a `null` documentId renders a zero-network manager.
 *
 * Uploads are SERIALIZED through one queue (FQ09 F-03). A drop used to fire
 * one mutation per file with the SAME captured `rowVersion`, so concurrent
 * uploads raced and all but one answered 409. Now one file is on the wire at a
 * time, and the next file is guarded on the `documentRowVersion` the previous
 * upload response returned. A failed file is marked failed (with its own
 * Arabic error) and the rest of the queue still runs; on a 409 the
 * authoritative detail is re-read before the next file so the queue recovers
 * from the stale version instead of 409-ing every remaining file.
 *
 * Failure feedback (e24-t10 / B2): both mutations report the server's
 * `detailAr` when the problem carries one, falling back to its `titleAr`. On a
 * 409 — and only a 409, per
 * `docs/feature-service-composition-standard.md:87-91` — the scoped
 * detail/policy/attachments branch is refetched, because a conflict means the
 * cached document the panel is rendering is no longer authoritative. This is
 * the same `useInvalidateDocumentDetail` recovery the lifecycle mutations use;
 * nothing is retried automatically and no state is written optimistically.
 */
export function useDocumentAttachmentManager(documentId: string | null): DocumentAttachmentManager {
  const detailQuery = useDocumentDetailQuery(documentId)
  const invalidateDetail = useInvalidateDocumentDetail()
  const document = detailQuery.data

  const [pendingUploads, setPendingUploads] = useState<PendingAttachmentUpload[]>([])
  const [deleteError, setDeleteError] = useState<string | null>(null)

  /**
   * The most recent failed upload's Arabic message. Derived from the pending
   * rows rather than kept as separate state, so it cannot go stale: it clears
   * exactly when the failed row is retried successfully or cancelled, and a
   * later successful file never erases an earlier file's failure.
   */
  let uploadError: string | null = null
  for (let index = pendingUploads.length - 1; index >= 0; index -= 1) {
    const entry = pendingUploads[index]!
    if (entry.failed === true) {
      uploadError = entry.error ?? null
      break
    }
  }

  /** Files not yet on the wire, in drop order. */
  const queueRef = useRef<QueuedUpload[]>([])
  /** The file currently on the wire, if any. */
  const activeFileRef = useRef<File | null>(null)
  /** Synchronous re-entrancy guard: a second drop joins the running drain. */
  const drainingRef = useRef(false)
  /**
   * The authoritative version the next upload is guarded on. Seeded from the
   * detail read, advanced by every upload response, and re-read after a 409.
   * Monotonic within one document: a detail refetch that resolves late with an
   * older body must never move the guard backwards.
   */
  const rowVersionRef = useRef(0)
  const rowVersionDocumentIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (rowVersionDocumentIdRef.current !== documentId) {
      rowVersionDocumentIdRef.current = documentId
      rowVersionRef.current = document?.rowVersion ?? 0
      return
    }
    if (document !== undefined) {
      rowVersionRef.current = Math.max(rowVersionRef.current, document.rowVersion)
    }
  }, [documentId, document])

  /**
   * D-LIFE-01 rule 6: a 409 means the cached document is stale, so the
   * authoritative detail/policy/attachments are refetched. Scoped to 409 —
   * a 403 or a network failure says nothing about document freshness, and
   * `docs/feature-service-composition-standard.md:87-91` forbids assuming a
   * cause a problem did not report.
   *
   * The broad `isConflictError` is deliberate here, unlike elsewhere: ANY 409
   * means the cached document moved on, and this path refetches without ever
   * claiming who changed it — so there is no concurrent-edit copy to mislead.
   */
  const recoverFromConflict = useCallback(
    (error: unknown) => {
      if (documentId === null || !isConflictError(error)) return
      void invalidateDetail(documentId)
    },
    [documentId, invalidateDetail],
  )

  /**
   * The queue drain. One mutation owns the whole drain, so `isUploading`
   * stays true from the first file to the last while the files themselves go
   * out strictly one at a time.
   */
  const uploadQueueMutation = useMutation({
    mutationFn: async () => {
      try {
        while (queueRef.current.length > 0) {
          const next = queueRef.current[0]!
          queueRef.current = queueRef.current.slice(1)
          activeFileRef.current = next.file
          setPendingUploads((previous) =>
            previous.map((pending) =>
              pending.file === next.file ? { ...pending, uploading: true } : pending,
            ),
          )
          try {
            const response = await attachmentService.uploadAttachment(documentId ?? '', {
              attachmentType: next.attachmentType,
              file: next.file,
              expectedRowVersion: rowVersionRef.current,
            })
            rowVersionRef.current = response.documentRowVersion
            setPendingUploads((previous) =>
              previous.filter((pending) => pending.file !== next.file),
            )
            if (documentId !== null) {
              void invalidateDetail(documentId)
            }
          } catch (error) {
            const message = attachmentErrorMessageAr(error)
            setPendingUploads((previous) =>
              previous.map((pending) =>
                pending.file === next.file
                  ? { ...pending, failed: true, uploading: false, error: message }
                  : pending,
              ),
            )
            recoverFromConflict(error)
            if (isConflictError(error) && documentId !== null) {
              // The queue must not keep replaying the version that just
              // conflicted. Re-read the document the way
              // `useRetryPaperReferenceMutation` does: the NEXT file is guarded
              // on the version the server holds now, not on the stale one.
              try {
                const latest = await documentService.getDocument(documentId)
                rowVersionRef.current = Math.max(rowVersionRef.current, latest.rowVersion)
              } catch {
                // Recovery read failed: leave the known version in place. The
                // next file reports its own conflict rather than reusing a
                // version this client silently invented.
              }
            }
          } finally {
            activeFileRef.current = null
          }
        }
      } finally {
        drainingRef.current = false
      }
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (attachment: DocumentAttachmentResponse) =>
      attachmentService.deleteAttachment(
        documentId ?? '',
        attachment.id,
        document?.rowVersion ?? 0,
      ),
    onSuccess: () => {
      setDeleteError(null)
      if (documentId !== null) {
        void invalidateDetail(documentId)
      }
    },
    onError: (error) => {
      setDeleteError(attachmentErrorMessageAr(error))
      recoverFromConflict(error)
    },
  })

  const onUpload = useCallback(
    (files: File[], attachmentType: AttachmentType) => {
      if (documentId === null || !isUploadable(document)) return

      // One pending row per file identity. A retry of a failed row re-queues it
      // and clears its failed/error markers; a file already queued or on the
      // wire is never enqueued twice.
      const enqueued: File[] = []
      for (const file of files) {
        if (activeFileRef.current === file) continue
        if (queueRef.current.some((item) => item.file === file)) continue
        queueRef.current.push({ file, attachmentType })
        enqueued.push(file)
      }
      if (enqueued.length === 0) return

      setPendingUploads((previous) => {
        const next = [...previous]
        for (const file of enqueued) {
          const index = next.findIndex((pending) => pending.file === file)
          if (index === -1) {
            next.push({ file, attachmentType })
          } else {
            next[index] = { file, attachmentType }
          }
        }
        return next
      })

      if (!drainingRef.current) {
        drainingRef.current = true
        uploadQueueMutation.mutate()
      }
    },
    [documentId, document, uploadQueueMutation],
  )

  const onRemove = useCallback(
    (attachment: DocumentAttachmentResponse) => {
      if (documentId === null || !isUploadable(document)) return

      deleteMutation.mutate(attachment)
    },
    [documentId, document, deleteMutation],
  )

  const onCancelPending = useCallback((file: File) => {
    // A queued file is cancelled for real: it is dropped before it reaches the
    // wire. A file already on the wire cannot be aborted here; its row is
    // removed and the response is discarded when it lands.
    queueRef.current = queueRef.current.filter((item) => item.file !== file)
    setPendingUploads((previous) => previous.filter((pending) => pending.file !== file))
  }, [])

  return {
    attachments: document?.attachments ?? EMPTY_ATTACHMENTS,
    pendingUploads,
    onUpload,
    onRemove,
    onCancelPending,
    isUploading: uploadQueueMutation.isPending,
    uploadError,
    readOnly: document?.documentStatus !== 'Draft',
    disabled: document === undefined || detailQuery.isFetching,
    deleteError,
  }
}
