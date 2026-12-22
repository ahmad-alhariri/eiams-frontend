import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { HttpResponse, delay, http } from 'msw'
import { type PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/shared/services/query.client'
import { apiClient } from '@/shared/services/api.client'
import type {
  AttachmentMutationResponse,
  DocumentAttachmentResponse,
} from '@/shared/documents/types/document-wire.types'
import {
  createDocumentAttachment,
  createWarehouseDocument,
  fixtureUuid,
} from '@/test/msw/factories'
import { wireDocumentDetails } from '@/test/msw/document-wire-fixtures'
import { readRequestForm } from '@/test/msw/multipart-parser'
import { apiJson, errJson, okJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

// jsdom's XHR serializer preserves File names; undici's fetch adapter drops
// them to "blob" and asserts on non-undici Files (see multipart-parser.ts).
apiClient.defaults.adapter = 'xhr'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import { useDocumentAttachmentManager } from './use-document-attachments'

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = fixtureUuid(150)
const SIGNED_ATTACHMENT_ID = fixtureUuid(170)

/**
 * The wire attachment record: `{ id, attachmentType, originalFilename, mimeType,
 * fileSize, uploadedAtUtc }`. The snapshot's `attachmentId` / `checksum` /
 * `uploadedBy` / `downloadUrl` are not served by the API.
 */
function signedAttachment(): DocumentAttachmentResponse {
  return {
    id: SIGNED_ATTACHMENT_ID,
    attachmentType: 'SignedOriginal',
    fileSize: 4,
    mimeType: 'application/pdf',
    originalFilename: 'signed.pdf',
    uploadedAtUtc: '2026-08-12T09:00:00.000Z',
  }
}

/**
 * The in-memory record the handlers project on every read: the detail endpoint
 * serves the flat `WarehouseDocumentDetails`, never the nested snapshot.
 */
function makeDraftDocument(attachments: readonly DocumentAttachmentResponse[] = []) {
  return createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentStatus: 'Draft',
    rowVersion: 1,
    attachments: attachments.map((attachment) =>
      createDocumentAttachment({
        attachmentId: attachment.id,
        attachmentType:
          attachment.attachmentType === 'Supporting' ? 'Supporting' : 'SignedOriginal',
        documentId: DOCUMENT_ID,
        fileSize: attachment.fileSize,
        mimeType: attachment.mimeType,
        originalFilename: attachment.originalFilename,
        uploadedAt: attachment.uploadedAtUtc,
      }),
    ),
  })
}

function makePostedDocument() {
  return createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentStatus: 'Posted',
    rowVersion: 2,
    attachments: makeDraftDocument([signedAttachment()]).attachments,
  })
}

function makeFile(name: string, type = 'application/pdf') {
  return new File([new Uint8Array(4)], name, { type })
}

/**
 * The live upload answer (`AttachmentMutationResponse`): the attachment is
 * NESTED under `attachment` and the document's NEW row version travels as
 * `documentRowVersion` — the value a serialized queue must guard the next
 * upload on.
 */
function uploadResponse(
  documentRowVersion: number,
  attachment: DocumentAttachmentResponse = signedAttachment(),
): AttachmentMutationResponse {
  return {
    attachmentId: attachment.id,
    attachment,
    documentRowVersion,
    malwareScanClean: true,
    malwareScanPolicy: 'Clean',
    removed: false,
  }
}

function createWrapper() {
  const client = createQueryClient()
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('useDocumentAttachmentManager', () => {
  it('uploads: drops the pending entry by file identity and refetches the detail', async () => {
    const store = { document: makeDraftDocument() }
    let detailRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.document))
      }),
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`,
        async ({ request }) => {
          const form = await readRequestForm(request)
          expect(form.get('attachmentType')).toBe('SignedOriginal')
          expect(form.get('expectedRowVersion')).toBe('1')
          store.document = { ...makeDraftDocument([signedAttachment()]), rowVersion: 2 }
          return apiJson(uploadResponse(2), { status: 201 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))
    const before = detailRequests

    const file = makeFile('signed.pdf')
    act(() => result.current.onUpload([file], 'SignedOriginal'))

    await waitFor(() => expect(result.current.pendingUploads).toHaveLength(0))
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))
    expect(result.current.attachments[0]?.id).toBe(SIGNED_ATTACHMENT_ID)
    expect(detailRequests).toBe(before + 1)
    expect(result.current.uploadError).toBeNull()
  })

  /**
   * FQ09 F-03: one drop used to fire every file's mutation at once with the
   * SAME captured rowVersion, so all but one raced into a 409. The queue must
   * send one file at a time and guard each next file on the version the
   * previous response returned.
   */
  it('serializes two dropped files and guards the second upload on the version the first returned', async () => {
    const store = { document: makeDraftDocument() }
    const first = makeFile('first.pdf')
    const second = makeFile('second.pdf')
    const receivedVersions: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    let releaseFirst: (() => void) | undefined
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`,
        async ({ request }) => {
          const form = await readRequestForm(request)
          const version = String(form.get('expectedRowVersion'))
          receivedVersions.push(version)
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          if (receivedVersions.length === 1) await firstHeld
          await delay(5)
          inFlight -= 1
          if (Number(version) !== store.document.rowVersion) {
            return errJson(409, {
              code: 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
              message: 'The document row version did not match.',
            })
          }
          const nextVersion = store.document.rowVersion + 1
          store.document = { ...store.document, rowVersion: nextVersion }
          return apiJson(uploadResponse(nextVersion), { status: 201 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))

    act(() => result.current.onUpload([first, second], 'Supporting'))
    try {
      // Progress: only the file on the wire is marked uploading; the queued one
      // waits its turn.
      await waitFor(
        () =>
          expect(
            result.current.pendingUploads.find((pending) => pending.file === first)?.uploading,
          ).toBe(true),
        { timeout: 1000 },
      )
      expect(
        result.current.pendingUploads.find((pending) => pending.file === second)?.uploading,
      ).toBeFalsy()
      expect(result.current.isUploading).toBe(true)
    } finally {
      releaseFirst?.()
    }

    await waitFor(() => expect(result.current.pendingUploads).toHaveLength(0))
    expect(receivedVersions).toEqual(['1', '2'])
    expect(maxInFlight).toBe(1)
    expect(result.current.uploadError).toBeNull()
  })

  /**
   * FQ09 F-03: a 409 on one file must not drop the rest of the queue. The
   * conflict refetches the authoritative version, and the next file is guarded
   * on that version instead of the stale one that just conflicted. The failed
   * file keeps its own Arabic error.
   */
  it('continues the queue after a 409 and guards the next upload on the refetched version', async () => {
    const store = { document: makeDraftDocument() }
    const first = makeFile('first.pdf')
    const conflicted = makeFile('conflicted.pdf')
    const last = makeFile('last.pdf')
    const receivedVersions: string[] = []
    const CONFLICT_AR = 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.'

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`,
        async ({ request }) => {
          const form = await readRequestForm(request)
          const version = String(form.get('expectedRowVersion'))
          receivedVersions.push(version)
          // The second queued file is the one the server refuses: another user
          // moved the document on while it was waiting behind the first.
          if (receivedVersions.length === 2) {
            store.document = { ...store.document, rowVersion: 7 }
            return errJson(409, {
              code: 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
              message: 'The document row version did not match.',
            })
          }
          const nextVersion = store.document.rowVersion + 1
          store.document = { ...store.document, rowVersion: nextVersion }
          return apiJson(uploadResponse(nextVersion), { status: 201 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))

    act(() => result.current.onUpload([first, conflicted, last], 'Supporting'))

    await waitFor(() => expect(receivedVersions).toHaveLength(3))
    expect(receivedVersions).toEqual(['1', '2', '7'])
    await waitFor(() => expect(result.current.pendingUploads).toHaveLength(1))
    expect(result.current.pendingUploads[0]).toMatchObject({
      file: conflicted,
      failed: true,
      error: CONFLICT_AR,
    })
    expect(result.current.uploadError).toBe(CONFLICT_AR)
  })

  it('keeps the pending entry failed and surfaces the Arabic upload error', async () => {
    const store = { document: makeDraftDocument() }
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`, () =>
        errJson(413, {
          code: 'DOCUMENT_ATTACHMENTS_FILE_TOO_LARGE',
          message: 'The uploaded file exceeds the allowed size.',
        }),
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))

    const file = makeFile('big.pdf')
    act(() => result.current.onUpload([file], 'Supporting'))

    await waitFor(() => expect(result.current.pendingUploads[0]?.failed).toBe(true))
    expect(result.current.pendingUploads[0]?.file).toBe(file)
    expect(result.current.uploadError).toBe('حجم الملف يتجاوز الحد المسموح.')
    expect(result.current.attachments).toHaveLength(0)
  })

  it('reuses the failed pending entry on retry and succeeds without duplicates', async () => {
    const store = { document: makeDraftDocument() }
    let uploadCalls = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`, async () => {
        uploadCalls += 1
        if (uploadCalls === 1) {
          return errJson(422, {
            code: 'DOCUMENT_ATTACHMENTS_STORAGE_FAILURE',
            message: 'The file could not be stored.',
          })
        }
        store.document = { ...makeDraftDocument([signedAttachment()]), rowVersion: 2 }
        return apiJson(uploadResponse(2), { status: 201 })
      }),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))

    const file = makeFile('signed.pdf')
    act(() => result.current.onUpload([file], 'SignedOriginal'))
    await waitFor(() => expect(result.current.pendingUploads[0]?.failed).toBe(true))
    expect(result.current.pendingUploads).toHaveLength(1)

    act(() => result.current.onUpload([file], 'SignedOriginal'))
    expect(result.current.pendingUploads).toHaveLength(1)

    await waitFor(() => expect(result.current.pendingUploads).toHaveLength(0))
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))
    expect(uploadCalls).toBe(2)
  })

  it('sends the loaded document rowVersion on remove and refetches the detail', async () => {
    const store = { document: makeDraftDocument([signedAttachment()]) }
    let detailRequests = 0
    let deletedRowVersion: string | null = null
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.document))
      }),
      http.delete(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments/:attachmentId`,
        ({ request }) => {
          deletedRowVersion = new URL(request.url).searchParams.get('expectedRowVersion')
          store.document = makeDraftDocument([])
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))
    const before = detailRequests

    act(() => result.current.onRemove(result.current.attachments[0]!))

    await waitFor(() => expect(result.current.attachments).toHaveLength(0))
    expect(deletedRowVersion).toBe('1')
    expect(detailRequests).toBe(before + 1)
    expect(result.current.deleteError).toBeNull()
  })

  it('marks the manager readOnly outside Draft and blocks uploads and removes', async () => {
    const store = { document: makePostedDocument() }
    let posts = 0
    let deletes = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`, () => {
        posts += 1
        return apiJson(uploadResponse(2), { status: 201 })
      }),
      http.delete(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments/:attachmentId`,
        () => {
          deletes += 1
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.disabled).toBe(false))
    expect(result.current.readOnly).toBe(true)
    expect(result.current.attachments).toHaveLength(1)

    act(() => result.current.onUpload([makeFile('note.pdf')], 'Supporting'))
    act(() => result.current.onRemove(result.current.attachments[0]!))

    expect(result.current.pendingUploads).toHaveLength(0)
    expect(posts).toBe(0)
    expect(deletes).toBe(0)
  })

  // e24-t10 / B2: the manager used to keep only `titleAr` and never refetched
  // on a 409. It now keeps the server's `detailAr` and, on a conflict only,
  // invalidates the scoped detail branch so the panel stops describing a
  // document the server has already changed.
  it('exposes the server Arabic detail on a 409, keeps the attachment, and refetches the detail', async () => {
    const store = { document: makeDraftDocument([signedAttachment()]) }
    let detailRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.document))
      }),
      http.delete(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments/:attachmentId`,
        ({ request }) => {
          expect(new URL(request.url).searchParams.get('expectedRowVersion')).toBe('1')
          return errJson(409, {
            code: 'WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH',
            message: 'The document row version did not match.',
            details: {
              currentRowVersion: 1,
              currentStatus: 'Draft',
              policy: store.document.policy,
            },
          })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))
    const before = detailRequests

    act(() => result.current.onRemove(result.current.attachments[0]!))

    await waitFor(() =>
      expect(result.current.deleteError).toBe(
        'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
      ),
    )
    expect(result.current.attachments).toHaveLength(1)
    // D-LIFE-01 rule 6: the cached document was stale, so it is refetched.
    await waitFor(() => expect(detailRequests).toBeGreaterThan(before))
  })

  it('falls back to the problem title when the failure carries no Arabic detail', async () => {
    const store = { document: makeDraftDocument([signedAttachment()]) }
    let detailRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.document))
      }),
      http.delete(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments/:attachmentId`,
        // A 403 carries the ERROR envelope. Emitting it through apiJson would
        // send `success: true` with HTTP 403, a shape the backend never
        // produces - so the Arabic title travels as `detailAr`.
        () =>
          errJson(403, {
            code: 'attachment.forbidden',
            message: 'Attachment deletion is not permitted.',
          }),
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.attachments).toHaveLength(1))
    const before = detailRequests

    act(() => result.current.onRemove(result.current.attachments[0]!))

    await waitFor(() =>
      expect(result.current.deleteError).toBe('لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.'),
    )
    // A 403 says nothing about document freshness, so it must not refetch.
    expect(detailRequests).toBe(before)
  })

  it('surfaces the server Arabic detail of a failed upload, not the generic title', async () => {
    const store = { document: makeDraftDocument() }
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson(wireDocumentDetails(store.document)),
      ),
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`, () =>
        errJson(409, {
          code: 'DOCUMENT_ATTACHMENTS_SIGNED_ORIGINAL_ALREADY_EXISTS',
          message: 'A signed original already exists for this document.',
        }),
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.readOnly).toBe(false))

    act(() => result.current.onUpload([makeFile('signed.pdf')], 'SignedOriginal'))

    await waitFor(() => expect(result.current.uploadError).not.toBeNull())
    expect(result.current.uploadError).toBe('أرشف النسخة الموقعة الحالية ثم أعد المحاولة.')
  })

  it('renders a zero-network manager for a null documentId', async () => {
    let detailRequests = 0
    let posts = 0
    let deletes = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(makeDraftDocument()))
      }),
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments`, () => {
        posts += 1
        return apiJson(uploadResponse(2), { status: 201 })
      }),
      http.delete(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/attachments/:attachmentId`,
        () => {
          deletes += 1
          return new HttpResponse(null, { status: 204 })
        },
      ),
    )

    const { result } = renderHook(() => useDocumentAttachmentManager(null), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.readOnly).toBe(true))
    act(() => result.current.onUpload([makeFile('note.pdf')], 'Supporting'))
    act(() => result.current.onCancelPending(makeFile('note.pdf')))
    act(() => result.current.onRemove(signedAttachment()))

    expect(result.current.attachments).toHaveLength(0)
    expect(result.current.pendingUploads).toHaveLength(0)
    expect(result.current.isUploading).toBe(false)
    expect(detailRequests).toBe(0)
    expect(posts).toBe(0)
    expect(deletes).toBe(0)
  })
})
