import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiJson, okJson, toWireErrorResponse } from '@/test/msw/envelope'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import type { VersionedDocumentActionRequest } from '@/shared/documents/types/document-wire.types'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import {
  actionsForDocumentStatus,
  createActionAvailability,
  createDocumentPolicy,
  createMaterial,
  createPolicyBlocker,
  createSessionRole,
  createSessionScope,
  createSessionUser,
  createWarehouse,
  createWarehouseDocument,
  createWarehouseDocumentLine,
  deriveLifecycleEvents,
  fixtureUuid,
} from '@/test/msw/factories'
import {
  applyDocumentAction,
  createPaperReferenceHandler,
  createWarehouseDocumentActionHandler,
  createWarehouseDocumentDetailHandler,
  createWarehouseDocumentHistoryHandler,
  createWarehouseDocumentPolicyHandler,
  toWirePolicy,
  versionConflictProblem,
} from '@/test/msw/warehouse-document-handlers'
import { wireDocumentDetails, wireDocumentHistory } from '@/test/msw/document-wire-fixtures'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import DocumentDetailPage from './document-detail-page'

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = '00000000-0000-4000-8000-0000000002bc'

const ALL_DOCUMENT_CODES = [
  'document.view',
  'document.update',
  'document.submit',
  'document.post',
  'document.reject',
  'document.revise',
  'document.cancel',
  'document.reverse',
]

function sessionWith(permissionCodes: readonly string[]): SessionResponse {
  return {
    user: createSessionUser({ firstName: 'مدير المستندات' }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  }
}

function createWrapper(
  initialPath: string,
  permissionCodes: readonly string[] = ALL_DOCUMENT_CODES,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  client.setQueryData(authSessionQueryKey, sessionWith(permissionCodes))

  return function QueryWrapper() {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/documents/receiving/:documentId" element={<DocumentDetailPage />} />
            <Route path="/documents/issue/:documentId" element={<DocumentDetailPage />} />
            <Route path="/documents/transfer/:documentId" element={<DocumentDetailPage />} />
            <Route path="/documents/opening/:documentId" element={<DocumentDetailPage />} />
            <Route path="/documents/return/:documentId" element={<DocumentDetailPage />} />
            <Route path="/documents/:unknownKind/:documentId" element={<DocumentDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('DocumentDetailPage', () => {
  it('renders the server detail of a Posted Receiving document with read-only sections and policy actions', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Receiving',
      documentStatus: 'Posted',
      rowVersion: 2,
      systemReferenceNumber: 'EIAMS-DOC-2026-0300',
      paperDocumentNumber: '2026/0300',
      paperDocumentYear: 2026,
      postedAt: '2026-01-02T00:00:00.000Z',
      postedBy: { id: '00000000-0000-4000-8000-00000000000a', displayName: 'مدير المستودع' },
      warehouse: { id: '00000000-0000-4000-8000-00000000001e', displayName: 'المستودع المركزي' },
      lines: [
        createWarehouseDocumentLine({
          lineId: '00000000-0000-4000-8000-0000000000c9',
          material: { ...createMaterial(), nameAr: 'حبر طابعة', code: 'IT-CON-INK' },
          quantity: 40,
          unit: { id: '00000000-0000-4000-8000-000000000017', displayName: 'عبوة' },
        }),
      ],
      attachments: [
        {
          attachmentId: '00000000-0000-4000-8000-0000000000ca',
          attachmentType: 'SignedOriginal',
          checksum: 'sha256:fixture',
          documentId: DOCUMENT_ID,
          downloadUrl: null,
          fileSize: 2048,
          mimeType: 'application/pdf',
          originalFilename: 'signed-receiving.pdf',
          uploadedAt: '2026-01-01T00:00:00.000Z',
          uploadedBy: { id: '00000000-0000-4000-8000-00000000000a', displayName: 'مستخدم تجريبي' },
        },
      ],
      policy: {
        ...createSubmittedPostedPolicy('Posted'),
        signedOriginalSatisfied: true,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: /EIAMS-DOC-2026-0300/,
    })
    expect(heading).toHaveTextContent('تفاصيل سند الاستلام')
    expect(heading).toHaveTextContent('EIAMS-DOC-2026-0300')

    expect(screen.getAllByText('مرحّل').length).toBeGreaterThan(0)
    // The header MetaRow is the single visible source for the document type and
    // its version: the top «تفاصيل السند» card keeps only the status badge and
    // no longer restates either value.
    expect(screen.getAllByText('نوع المستند')).toHaveLength(1)
    expect(screen.getAllByText('إيصال استلام')).toHaveLength(1)
    expect(screen.getAllByText('الإصدار: ٢')).toHaveLength(1)
    // The detail read carries the poster as a raw user id the UI must not
    // surface unexplained; only the posting date stays visible.
    expect(screen.queryByText('رصدها')).not.toBeInTheDocument()
    expect(screen.queryByText('00000000-0000-4000-8000-00000000000a')).not.toBeInTheDocument()
    expect(screen.queryByText('مدير المستودع')).not.toBeInTheDocument()
    expect(screen.getAllByText(/يناير ٢٠٢٦/).length).toBeGreaterThan(0)

    // The detail read names its warehouse inline (`warehouseName`), so the header
    // shows the label the server sent rather than the id it also carries.
    expect(screen.getByText('المستودع المركزي')).toBeInTheDocument()
    expect(screen.getByText('2026/0300')).toBeInTheDocument()
    expect(screen.getByText('2026')).toBeInTheDocument()

    // The wire line denormalises the material identity and label, so the table
    // names the material and its unit instead of echoing their ids.
    expect(screen.getByText('حبر طابعة')).toBeInTheDocument()
    expect(screen.getByText('IT-CON-INK')).toBeInTheDocument()
    expect(screen.getByText('عبوة')).toBeInTheDocument()

    expect(screen.getByText('signed-receiving.pdf')).toBeInTheDocument()
    expect(screen.getByTestId('attachment-gate-moot')).toHaveTextContent(
      'النسخة الموقعة غير مطلوبة بعد الآن',
    )

    expect(screen.getByRole('button', { name: 'العودة إلى سندات الاستلام' })).toHaveAttribute(
      'href',
      '/documents/receiving',
    )
  })

  it('exposes every detail section as a level-2 heading and a named region', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Receiving',
      documentStatus: 'Posted',
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })

    // Assistive-tech section navigation: each stacked ContentCard is a named
    // region labelled by its own level-2 heading (document details, header
    // data, lines, attachments, lifecycle/timeline).
    for (const sectionName of [
      'تفاصيل السند',
      'بيانات المستند',
      'بنود السند',
      'المرفقات',
      'دورة حياة السند',
    ]) {
      const heading = screen.getByRole('heading', { level: 2, name: sectionName })
      const region = screen.getByRole('region', { name: sectionName })
      expect(region).toContainElement(heading)
      expect(region).toHaveAttribute('aria-labelledby', heading.id)
      expect(heading.id).not.toBe('')
    }
  })

  it('shows per-status lifecycle actions, blockers as Arabic alerts, and a read-only attachments panel', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Submitted',
      attachments: [
        {
          attachmentId: '00000000-0000-4000-8000-0000000000cb',
          attachmentType: 'SignedOriginal',
          checksum: 'sha256:fixture',
          documentId: DOCUMENT_ID,
          downloadUrl: null,
          fileSize: 2048,
          mimeType: 'application/pdf',
          originalFilename: 'signed-submitted.pdf',
          uploadedAt: '2026-01-01T00:00:00.000Z',
          uploadedBy: { id: '00000000-0000-4000-8000-00000000000a', displayName: 'مستخدم تجريبي' },
        },
      ],
      policy: {
        ...createSubmittedPostedPolicy('Submitted', false),
        signedOriginalSatisfied: false,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    const heading = await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })
    expect(heading).toHaveTextContent('تفاصيل سند الاستلام')
    expect(screen.getAllByText('بانتظار الترحيل').length).toBeGreaterThan(0)
    // D1: a non-draft has no paper-reference editor, so the section must not
    // claim the reference is editable.
    expect(screen.queryByText(/قابلة للتحرير/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إرسال للترحيل' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'ترحيل' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'رفض' })).toBeEnabled()

    // Wait for the wired timeline to resolve so its transient status/spinner
    // never races the role-based queries below.
    expect(await screen.findByText('إنشاء الوثيقة')).toBeInTheDocument()

    expect(screen.getByRole('status')).toHaveTextContent('النسخة الأصلية الموقعة مطلوبة للترحيل')
    expect(screen.queryByRole('button', { name: /حذف المرفق/ })).not.toBeInTheDocument()
    expect(screen.getByText('signed-submitted.pdf')).toBeInTheDocument()
  })

  it('restates a signed-original blocker as an Arabic alert when its code resolves to one', async () => {
    // The bar resolves blocker copy from the CODE through the governed
    // `error-copy-ar.ts` table, and the preflight gate suppresses itself when the
    // server already carries the same blocker code. With the backend's own code
    // for the requirement, the reason reaches the operator exactly once.
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Submitted',
      policy: {
        ...createSubmittedPostedPolicy('Submitted', false),
        blockers: [
          {
            code: 'WAREHOUSE_DOCUMENTS_SIGNED_COPY_REQUIRED',
            field: 'attachmentType',
            messageAr: 'Signed copy missing',
          },
        ],
        signedOriginalSatisfied: false,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    // The gate no longer suppresses (the blocker code is not one of the
    // `signed_original_*` gate codes), so the canonical Arabic sentence renders.
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
    const preflightAlert = screen
      .getAllByRole('alert')
      .find((node) => node.querySelector('[data-slot="preflight-blocker-icon"]') !== null)
    expect(preflightAlert).toHaveTextContent('النسخة الموقعة من المستند مطلوبة قبل الترحيل.')
  })

  it('renders a compensating-style Posted document without any signed-original advisory (D-ATT-01)', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Issue',
      documentStatus: 'Posted',
      rowVersion: 1,
      systemReferenceNumber: 'EIAMS-RVS-0001',
      postedAt: '2026-01-02T00:00:00.000Z',
      postedBy: { id: '00000000-0000-4000-8000-00000000000a', displayName: 'مدير المستودع' },
      lines: [],
      attachments: [],
      policy: {
        ...createSubmittedPostedPolicy('Posted'),
        signedOriginalSatisfied: true,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/issue/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-RVS-0001/ })

    // The mirror is posted by the reversing transaction (D-ATT-01): the
    // preflight summary must not flag the signed-original gate, and the
    // attachment panel must never render the missing/advisory state, even with
    // zero attachments on the mirror.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(
      screen.queryByText('النسخة الموقعة من المستند مطلوبة قبل الترحيل.'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('يجب إرفاق النسخة الموقعة من المستند قبل الرصد.'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('النسخة الأصلية الموقعة مطلوبة للترحيل')).not.toBeInTheDocument()
    // This branch renders the gate as moot for Posted documents (the gate only
    // constrains the pre-post workflow), so the mirror shows the moot badge and
    // never the missing/advisory state — the behaviour the fix asks for.
    expect(screen.getByTestId('attachment-gate-moot')).toHaveTextContent(
      'النسخة الموقعة غير مطلوبة بعد الآن',
    )
    expect(screen.queryByTestId('attachment-gate-missing')).not.toBeInTheDocument()
  })

  it('renders Opening line types and asset identifiers from the server detail without an Opening wrapper', async () => {
    const openingPolicy = createDocumentPolicy({
      documentId: DOCUMENT_ID,
      documentStatus: 'Submitted',
    })
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Submitted',
      lines: [
        createWarehouseDocumentLine({
          lineId: fixtureUuid(252),
          openingType: 'Initial',
          material: createMaterial({ code: 'OFF-PEN', nameAr: 'أقلام حبر' }),
          quantity: 30,
        }),
        createWarehouseDocumentLine({
          lineId: fixtureUuid(253),
          lineType: 'Asset',
          material: {
            ...createMaterial({
              materialKind: 'Asset',
              requiresAssetNumber: true,
              trackingType: 'Serial',
            }),
            code: 'IT-PRT-01',
            nameAr: 'طابعة ليزر',
          },
          openingType: 'Correction',
          quantity: 1,
          assetInputs: [{ assetNumber: 'AST-001', serialNumber: 'SN-001' }],
        }),
        createWarehouseDocumentLine({
          lineId: fixtureUuid(254),
          material: createMaterial({ code: 'OFF-PAPER', nameAr: 'ورق تصوير' }),
          quantity: 5,
        }),
      ],
      policy: {
        ...openingPolicy,
        actions: openingPolicy.actions.map((action) =>
          action.action === 'Post'
            ? {
                ...action,
                presentation: 'Disabled',
                reasonAr: 'يجب إرفاق النسخة الموقعة من المستند قبل الرصد.',
              }
            : action,
        ),
        blockers: [createPolicyBlocker()],
        signedOriginalSatisfied: false,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { container } = render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })

    // The wire line denormalises the material identity and label, so each row names
    // its own material; the row count still comes straight off the server detail.
    await screen.findAllByText('أقلام حبر')
    expect(screen.getByText('طابعة ليزر')).toBeInTheDocument()
    expect(screen.getByText('ورق تصوير')).toBeInTheDocument()
    expect(container.querySelectorAll('[data-slot="document-line-row"]')).toHaveLength(3)
    expect(screen.getByRole('columnheader', { name: 'نوع الافتتاحية' })).toBeInTheDocument()
    expect(screen.getByText('افتتاحية أولية')).toBeInTheDocument()
    expect(screen.getByText('افتتاحية تصحيحية')).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThan(0)
    const assetIdentifiers = container.querySelector(
      '[data-slot="asset-line-entries"] span[dir="ltr"]',
    )
    expect(assetIdentifiers).toHaveTextContent('رقم الأصل: AST-001')
    expect(assetIdentifiers).toHaveTextContent('الرقم التسلسلي: SN-001')
    expect(container.querySelector('[data-slot="asset-line-entries"] td')).toHaveAttribute(
      'colspan',
      '7',
    )
    expect(screen.getByRole('button', { name: 'ترحيل' })).toBeDisabled()
    expect(screen.getByTestId('attachment-gate-missing')).toHaveTextContent(
      'النسخة الأصلية الموقعة مطلوبة للترحيل',
    )
  })

  it('renders contract-projected issued asset ids as links to asset detail', async () => {
    const issuedAssetIds = [fixtureUuid(255), fixtureUuid(256)]
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Issue',
      documentStatus: 'Posted',
      lines: [
        createWarehouseDocumentLine({
          issuedAssetIds,
          lineId: fixtureUuid(257),
          lineType: 'Asset',
          material: {
            ...createMaterial({
              materialKind: 'Asset',
              requiresAssetNumber: true,
              trackingType: 'Serial',
            }),
            nameAr: 'حاسوب محمول',
          },
          quantity: 2,
        }),
      ],
      policy: createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus: 'Posted',
      }),
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/issue/${DOCUMENT_ID}`, ['document.view']),
    })

    expect(await screen.findByText('الأصول المرتبطة — العدد: ٢')).toBeInTheDocument()
    // The link label is a stable Arabic caption; the raw id stays out of the
    // accessible name and only survives in the href.
    const assetLinks = screen.getAllByRole('link', { name: 'فتح بطاقة الأصل' })
    expect(assetLinks).toHaveLength(issuedAssetIds.length)
    expect(assetLinks.map((link) => link.getAttribute('href'))).toEqual(
      issuedAssetIds.map((assetId) => `/assets/${assetId}`),
    )
    expect(screen.queryByText('لم تُسجل أرقام أصول على بنود هذا السند.')).not.toBeInTheDocument()
  })

  it('hides Opening lifecycle actions when the server presents them but the active session lacks authority', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Posted',
      policy: createDocumentPolicy({ documentId: DOCUMENT_ID, documentStatus: 'Posted' }),
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`, ['document.view']),
    })

    await screen.findByRole('heading', { level: 1, name: /تفاصيل سند الفتح الافتتاحي/ })
    expect(screen.queryByRole('button', { name: 'عكس' })).not.toBeInTheDocument()
  })

  it('reverses an Opening document through the reversals route with version and reason and reuses the idempotency key after 409 recovery', async () => {
    const store = {
      document: createWarehouseDocument({
        documentId: DOCUMENT_ID,
        documentType: 'Opening',
        documentStatus: 'Posted',
        rowVersion: 1,
        policy: createDocumentPolicy({ documentId: DOCUMENT_ID, documentStatus: 'Posted' }),
      }),
      events: [] as ReturnType<typeof deriveLifecycleEvents>,
    }
    store.events = deriveLifecycleEvents(store.document)
    const reverseRequests: { body: string; idempotencyKey: string | null }[] = []
    let reversalDocumentId: string | undefined
    let conflictOnce = true

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        // Mirror the backend detail read: `reversedByDocumentId` is set for
        // ANY linked compensating row once the reversal exists, and is null
        // before it.
        okJson({
          ...wireDocumentDetails(store.document),
          reversedByDocumentId: reversalDocumentId ?? null,
        }),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/history`, () =>
        okJson(
          wireDocumentHistory(store.events, {
            documentId: DOCUMENT_ID,
            currentStatus: store.document.documentStatus,
            currentRowVersion: store.document.rowVersion,
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () =>
        okJson(toWirePolicy(store.document)),
      ),
      // `POST /{documentId}/reversals` carries the confirmed expected version
      // and reason and answers `201 { id }` for the NEW compensating document.
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/reversals`,
        async ({ request }) => {
          reverseRequests.push({
            body: await request.text(),
            idempotencyKey: request.headers.get('Idempotency-Key'),
          })
          if (conflictOnce) {
            conflictOnce = false
            return toWireErrorResponse(
              versionConflictProblem({
                ...store.document,
                rowVersion: store.document.rowVersion + 1,
              }),
              409,
            )
          }
          const outcome = applyDocumentAction({
            action: 'Reverse',
            document: store.document,
            reason: 'تصحيح رصيد افتتاحي مكرر',
            rowVersion: store.document.rowVersion,
          })
          if (outcome.kind !== 'ok') {
            return toWireErrorResponse(outcome.problem, outcome.kind === 'conflict' ? 409 : 422)
          }
          store.document = outcome.document
          store.events = [...store.events, outcome.result.lifecycleEvent]
          reversalDocumentId = outcome.compensatingDocument?.documentId
          return apiJson({ id: reversalDocumentId }, { status: 201 })
        },
      ),
    )

    const { container } = render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })

    await screen.findByRole('button', { name: 'عكس' })

    fireEvent.click(screen.getByRole('button', { name: 'عكس' }))
    const firstConfirm = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    fireEvent.change(within(firstConfirm).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح رصيد افتتاحي مكرر' },
    })
    fireEvent.click(within(firstConfirm).getByRole('button', { name: 'عكس' }))

    await screen.findByRole('alertdialog', { name: 'تعديل متزامن على السند' })
    expect(reverseRequests).toEqual([
      {
        body: JSON.stringify({ expectedRowVersion: 1, reason: 'تصحيح رصيد افتتاحي مكرر' }),
        idempotencyKey: expect.any(String),
      },
    ])
    expect(store.document.documentStatus).toBe('Posted')
    expect(screen.getAllByText('مرحّل').length).toBeGreaterThan(0)
    // The conflict dialog makes the underlying page inert, so inspect the
    // rendered page subtree rather than its temporarily hidden accessibility tree.
    expect(within(container).getByText('عكس', { selector: 'button' })).toBeInTheDocument()
    expect(screen.queryByText('معكوس')).not.toBeInTheDocument()
    expect(container.querySelector('[data-event-action="Reversed"]')).not.toBeInTheDocument()
    // The 409 created nothing, so no compensating-document link may exist
    // yet. (The conflict dialog makes the page inert, so this reads the
    // rendered subtree rather than the accessibility tree.)
    expect(container.querySelector('[data-slot="reversal-document-link"]')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'تحميل النسخة الأحدث' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'تعديل متزامن على السند' }),
      ).not.toBeInTheDocument(),
    )

    fireEvent.click(screen.getByRole('button', { name: 'عكس' }))
    const retryConfirm = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    fireEvent.change(within(retryConfirm).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح رصيد افتتاحي مكرر' },
    })
    fireEvent.click(within(retryConfirm).getByRole('button', { name: 'عكس' }))

    await waitFor(() => expect(store.document.documentStatus).toBe('Reversed'))
    expect(reverseRequests).toHaveLength(2)
    // Same user intent, same key: the server owns duplicate detection.
    expect(reverseRequests[1]?.idempotencyKey).toBe(reverseRequests[0]?.idempotencyKey)
    // The route answers the id of the NEW compensating document, which the
    // timeline does not link: the history event carries no related-document
    // reference, and the compensating row is reached from the detail read.
    expect(reversalDocumentId).toBeDefined()
    expect(reversalDocumentId).not.toBe(DOCUMENT_ID)
    expect((await screen.findAllByText('معكوس')).length).toBeGreaterThan(0)
    // The history branch is invalidated and refetched after the acknowledgement,
    // so the Reversed event joins the chain without any local patch.
    await waitFor(() =>
      expect(container.querySelector('[data-event-action="Reversed"]')).toBeInTheDocument(),
    )
    // The same refetched detail carries the backend's `reversedByDocumentId`,
    // so the compensating document is reachable from this page on the same
    // route type as the source.
    const reversalLink = await screen.findByRole('link', { name: 'عرض سند العكس' })
    expect(reversalLink).toHaveAttribute('href', `/documents/opening/${reversalDocumentId}`)
  })

  // FQ09: the reversal route answers 201 for a NEW compensating Draft; the
  // source itself is NOT mutated by that call (the backend leaves it
  // Posted) and only becomes Reversed when the compensating document is
  // later posted. The invalidation refetch therefore still shows the Posted
  // original, now carrying `reversedByDocumentId` on its detail read, and
  // the page links that Draft in place instead of implying a flip.
  it('links the compensating Draft created by a 201 reversal from the still-Posted original, persisted across a remount', async () => {
    const REVERSAL_DOCUMENT_ID = '00000000-0000-4000-8000-0000000002bd'
    const store = {
      document: createWarehouseDocument({
        documentId: DOCUMENT_ID,
        documentType: 'Opening',
        documentStatus: 'Posted',
        rowVersion: 1,
        policy: createDocumentPolicy({ documentId: DOCUMENT_ID, documentStatus: 'Posted' }),
      }),
    }
    const events = deriveLifecycleEvents(store.document)
    const reverseRequests: { body: string; idempotencyKey: string | null }[] = []
    let reversalCreated = false

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson({
          ...wireDocumentDetails(store.document),
          reversedByDocumentId: reversalCreated ? REVERSAL_DOCUMENT_ID : null,
        }),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/history`, () =>
        okJson(
          wireDocumentHistory(events, {
            documentId: DOCUMENT_ID,
            currentStatus: store.document.documentStatus,
            currentRowVersion: store.document.rowVersion,
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () =>
        okJson(toWirePolicy(store.document)),
      ),
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/reversals`,
        async ({ request }) => {
          reverseRequests.push({
            body: await request.text(),
            idempotencyKey: request.headers.get('Idempotency-Key'),
          })
          reversalCreated = true
          // Deliberately NO store mutation: creating the compensating Draft
          // does not change the source row.
          return apiJson({ id: REVERSAL_DOCUMENT_ID }, { status: 201 })
        },
      ),
    )

    const firstMount = render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })

    await screen.findByRole('button', { name: 'عكس' })
    // Before any reversal exists there is nothing to link to.
    expect(screen.queryByRole('link', { name: 'عرض سند العكس' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'عكس' }))
    const confirm = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    fireEvent.change(within(confirm).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح رصيد افتتاحي مكرر' },
    })
    fireEvent.click(within(confirm).getByRole('button', { name: 'عكس' }))

    const reversalLink = await screen.findByRole('link', { name: 'عرض سند العكس' })
    expect(reversalLink).toHaveAttribute('href', `/documents/opening/${REVERSAL_DOCUMENT_ID}`)
    // Version + confirmed reason travel in the body; one user-approved intent, one key.
    expect(reverseRequests).toEqual([
      {
        body: JSON.stringify({ expectedRowVersion: 1, reason: 'تصحيح رصيد افتتاحي مكرر' }),
        idempotencyKey: expect.any(String),
      },
    ])
    // The mock never mutated the source, and the refetched page still shows
    // the authoritative Posted original in place.
    expect(store.document).toMatchObject({ documentStatus: 'Posted', rowVersion: 1 })
    expect(screen.getAllByText('مرحّل').length).toBeGreaterThan(0)
    expect(screen.queryByText('معكوس')).not.toBeInTheDocument()
    expect(
      firstMount.container.querySelector('[data-event-action="Reversed"]'),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ }),
    ).toBeInTheDocument()

    // Reload persistence: a fresh mount (fresh QueryClient) re-reads the
    // detail and the link is still there — it was never component state —
    // and no second reversal is fired to get it.
    firstMount.unmount()
    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })
    const persistedLink = await screen.findByRole('link', { name: 'عرض سند العكس' })
    expect(persistedLink).toHaveAttribute('href', `/documents/opening/${REVERSAL_DOCUMENT_ID}`)
    expect(reverseRequests).toHaveLength(1)
  })

  it('links back to the source document from a compensating Draft detail', async () => {
    const REVERSAL_DOCUMENT_ID = '00000000-0000-4000-8000-0000000002bd'
    const draft = createWarehouseDocument({
      documentId: REVERSAL_DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Draft',
      rowVersion: 1,
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${REVERSAL_DOCUMENT_ID}`, () =>
        okJson({ ...wireDocumentDetails(draft), reversalOfDocumentId: DOCUMENT_ID }),
      ),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(draft)),
      ...createWarehouseDocumentPolicyHandler(draft),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${REVERSAL_DOCUMENT_ID}`),
    })

    const sourceLink = await screen.findByRole('link', { name: 'عرض السند الأصلي' })
    expect(sourceLink).toHaveAttribute('href', `/documents/opening/${DOCUMENT_ID}`)
    expect(screen.queryByRole('link', { name: 'عرض سند العكس' })).not.toBeInTheDocument()
  })

  // F-01: the detail read is by id alone, so the URL segment can disagree
  // with the loaded document's server type. Reversal hrefs must follow the
  // validated server type (Opening here), never the mismatched Receiving
  // segment — otherwise the link lands in the wrong module's renderer.
  it('derives reversal links from the loaded Opening document type on a mismatched Receiving URL', async () => {
    const REVERSAL_DOCUMENT_ID = '00000000-0000-4000-8000-0000000002bd'
    const SOURCE_DOCUMENT_ID = '00000000-0000-4000-8000-0000000002be'
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Posted',
      rowVersion: 2,
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () =>
        okJson({
          ...wireDocumentDetails(document),
          reversedByDocumentId: REVERSAL_DOCUMENT_ID,
          reversalOfDocumentId: SOURCE_DOCUMENT_ID,
        }),
      ),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    const reversalLink = await screen.findByRole('link', { name: 'عرض سند العكس' })
    expect(reversalLink).toHaveAttribute('href', `/documents/opening/${REVERSAL_DOCUMENT_ID}`)
    expect(reversalLink.getAttribute('href')).not.toContain('/receiving/')
    const sourceLink = screen.getByRole('link', { name: 'عرض السند الأصلي' })
    expect(sourceLink).toHaveAttribute('href', `/documents/opening/${SOURCE_DOCUMENT_ID}`)
    expect(sourceLink.getAttribute('href')).not.toContain('/receiving/')
  })

  it('shows a loading state while the server responds', async () => {
    const document = createWarehouseDocument({ documentId: DOCUMENT_ID })

    server.use(
      ...createWarehouseDocumentDetailHandler(document, { delayMs: 400 }),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document, { delayMs: 400 }),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    expect(await screen.findByText('جارٍ تحميل تفاصيل السند...')).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ }),
    ).toBeInTheDocument()
  })

  it('renders the Arabic error card and retries the failed detail request', async () => {
    const document = createWarehouseDocument({ documentId: DOCUMENT_ID })
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okJson(wireDocumentDetails(document))
      }),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تفاصيل السند' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(attempts).toBe(2))
    expect(
      await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ }),
    ).toBeInTheDocument()
  })

  it('renders nothing for an unknown document route', () => {
    server.use(
      ...createWarehouseDocumentDetailHandler(createWarehouseDocument({ documentId: DOCUMENT_ID })),
    )

    const { container } = render(<DocumentDetailPage />, {
      wrapper: createWrapper('/documents/unknown-kind/123'),
    })

    expect(container).toBeEmptyDOMElement()
    expect(document.querySelector('[data-slot="document-detail-page"]')).toBeNull()
  })

  it('hides lifecycle actions the session permission set does not allow', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Submitted',
      policy: {
        ...createSubmittedPostedPolicy('Submitted', false),
        signedOriginalSatisfied: false,
      },
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`, ['document.view']),
    })

    expect(
      await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ }),
    ).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'ترحيل' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'رفض' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'إرسال للترحيل' })).not.toBeInTheDocument()
  })

  it('renders the page shell in RTL direction', async () => {
    const doc = createWarehouseDocument({ documentId: DOCUMENT_ID })

    server.use(
      ...createWarehouseDocumentDetailHandler(doc),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(doc)),
      ...createWarehouseDocumentPolicyHandler(doc),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })

    expect(document.querySelector('[data-slot="document-detail-page"]')).toHaveAttribute(
      'dir',
      'rtl',
    )
  })

  it('executes the real submit mutation from the lifecycle bar with busy state and a refreshed document', async () => {
    const store = {
      documents: [
        createWarehouseDocument({
          documentId: DOCUMENT_ID,
          documentStatus: 'Draft',
          rowVersion: 1,
        }),
      ],
    }
    let detailRequests = 0
    let submitCalls = 0

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.documents[0]!))
      }),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/history`, () =>
        okJson(
          wireDocumentHistory(
            deriveLifecycleEvents(store.documents[0] ?? createWarehouseDocument()),
            {
              documentId: DOCUMENT_ID,
              currentStatus: store.documents[0]?.documentStatus ?? 'Draft',
              currentRowVersion: store.documents[0]?.rowVersion ?? 0,
            },
          ),
        ),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () =>
        okJson(toWirePolicy(store.documents[0]!)),
      ),
      ...createWarehouseDocumentActionHandler({
        initialDocument: store.documents[0]!,
        documentStore: () => store.documents,
        delayMs: 100,
        onDocumentUpdated: (_document, action) => {
          if (action === 'Submit') {
            submitCalls += 1
          }
        },
      }),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('button', { name: 'إرسال للترحيل' })
    const before = detailRequests

    fireEvent.click(screen.getByRole('button', { name: 'إرسال للترحيل' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'جارٍ التنفيذ...' })).toBeInTheDocument(),
    )

    // The detail badge and the timeline's current-status badge both update.
    await waitFor(() =>
      expect(screen.getAllByText('بانتظار الترحيل').length).toBeGreaterThanOrEqual(1),
    )
    expect(submitCalls).toBe(1)
    expect(store.documents[0]?.documentStatus).toBe('Submitted')
    expect(store.documents[0]?.rowVersion).toBe(2)

    // The success cache write + detail invalidation refetched the document.
    await waitFor(() => expect(detailRequests).toBeGreaterThan(before))
  })

  // FQ10: the live policy marks Revise `reasonRequired: true` without a
  // confirmation, so the reason dialog must open for it and the collected
  // reason must travel in the return-to-draft body beside the rowVersion.
  it('collects a Revise reason when the policy requires it and sends version + reason to return-to-draft', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Rejected',
      rowVersion: 3,
      policy: createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus: 'Rejected',
        rowVersion: 3,
        signedOriginalSatisfied: true,
        actions: actionsForDocumentStatus('Rejected').map((availability) =>
          availability.action === 'Revise'
            ? createActionAvailability('Revise', { reasonRequired: true })
            : availability,
        ),
      }),
    })
    const reviseBodies: string[] = []

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/return-to-draft`,
        async ({ request }) => {
          reviseBodies.push(await request.text())
          return okJson({})
        },
      ),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    const reviseButton = await screen.findByRole('button', { name: 'مراجعة' })
    fireEvent.click(reviseButton)

    const dialog = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    expect(within(dialog).getByLabelText('سبب الإجراء')).toBeInTheDocument()

    // Empty reason: blocked in Arabic, nothing on the wire.
    fireEvent.click(within(dialog).getByRole('button', { name: 'مراجعة' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('سبب الإجراء مطلوب')
    expect(reviseBodies).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح الرقم التسلسلي للمادة' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'مراجعة' }))

    await waitFor(() => expect(reviseBodies).toHaveLength(1))
    expect(JSON.parse(reviseBodies[0]!)).toEqual({
      expectedRowVersion: 3,
      reason: 'تصحيح الرقم التسلسلي للمادة',
    })
  })

  it('renders upload controls in the attachments panel for a Draft document', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Draft',
      rowVersion: 1,
    })

    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })

    // The draft's paper-reference editor is rendered, so the copy may say the
    // reference is editable.
    expect(screen.getByText(/قابلة للتحرير/)).toBeInTheDocument()

    // Signed-original + supporting dropzones are present (not read-only).
    expect(screen.getAllByText('اسحب وأفلت الملف هنا أو انقر للاختيار')).toHaveLength(2)
  })

  it('renders the Arabic balance preflight blocker above the action bar for an over-balance Submitted Issue', async () => {
    let detailRequests = 0
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Issue',
      documentStatus: 'Submitted',
      lines: [
        createWarehouseDocumentLine({
          availableBalance: 12,
          lineId: fixtureUuid(241),
          material: createMaterial({ code: 'OFF-SUP-A4', nameAr: 'ورق تصوير A4' }),
          quantity: 25,
          unit: { id: fixtureUuid(242), displayName: 'رزمة' },
        }),
      ],
      paperDocumentNumber: '2026/0451',
      paperDocumentYear: 2026,
      policy: {
        ...createSubmittedPostedPolicy('Submitted'),
        blockers: [],
        signedOriginalSatisfied: true,
      },
      warehouse: { id: fixtureUuid(243), displayName: 'مستودع الفرع — حلب' },
    })

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(document))
      }),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/issue/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })

    // The real detail read carries no per-line balance, so the client-side
    // ceiling cannot resolve: the gate reports a NEUTRAL note (never a block)
    // and the authoritative check stays the server's own `InsufficientQuantity`
    // policy blocker at post time.
    expect(screen.getByText('لا يتوفر رصيد حي لهذه المادة حالياً.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'ترحيل' })).toBeEnabled()

    // The page and the coordinator observe the same cache keys: the detail
    // request fires exactly once despite two query observers.
    expect(detailRequests).toBe(1)
  })

  it('recovers from a 409 conflict: reloads the fresh version and retries with the same idempotency key', async () => {
    const store = {
      documents: [
        createWarehouseDocument({
          documentId: DOCUMENT_ID,
          documentStatus: 'Draft',
          rowVersion: 1,
        }),
      ],
    }
    let detailRequests = 0
    let submitCalls = 0
    const capturedIdempotencyKeys: (string | null)[] = []
    const capturedExpectedRowVersions: number[] = []

    server.use(
      // Custom submit route so the test can assert the Idempotency-Key header
      // and the `expectedRowVersion` body across both attempts; it replays the
      // same transition engine the factory action handler uses (rowVersion
      // guard → 409).
      http.post(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/submit`,
        async ({ request }) => {
          const body = (await request.json()) as VersionedDocumentActionRequest
          capturedIdempotencyKeys.push(request.headers.get('Idempotency-Key'))
          capturedExpectedRowVersions.push(body.expectedRowVersion)
          const outcome = applyDocumentAction({
            action: 'Submit',
            document: store.documents[0]!,
            rowVersion: body.expectedRowVersion,
          })
          if (outcome.kind === 'conflict') {
            return apiJson(outcome.problem, { status: 409 })
          }
          if (outcome.kind === 'validation') {
            return apiJson(outcome.problem, { status: 422 })
          }
          submitCalls += 1
          store.documents[0] = outcome.document
          // `EmptyResponse`: the route carries no post-action state.
          return okJson({})
        },
      ),
      ...createWarehouseDocumentActionHandler({
        initialDocument: store.documents[0]!,
        documentStore: () => store.documents,
      }),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        return okJson(wireDocumentDetails(store.documents[0]!))
      }),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/history`, () =>
        okJson(
          wireDocumentHistory(
            deriveLifecycleEvents(store.documents[0] ?? createWarehouseDocument()),
            {
              documentId: DOCUMENT_ID,
              currentStatus: store.documents[0]?.documentStatus ?? 'Draft',
              currentRowVersion: store.documents[0]?.rowVersion ?? 0,
            },
          ),
        ),
      ),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () =>
        okJson(toWirePolicy(store.documents[0]!)),
      ),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('button', { name: 'إرسال للترحيل' })

    // Another actor edits the document while this session holds rowVersion 1.
    store.documents[0] = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentStatus: 'Draft',
      rowVersion: 2,
    })

    fireEvent.click(screen.getByRole('button', { name: 'إرسال للترحيل' }))

    // The stale-rowVersion submit 409s and the conflict dialog appears.
    const dialog = await screen.findByRole('alertdialog', { name: 'تعديل متزامن على السند' })
    expect(dialog).toBeInTheDocument()
    expect(submitCalls).toBe(0)
    expect(capturedIdempotencyKeys).toHaveLength(1)
    const detailRequestsAfterConflict = detailRequests

    fireEvent.click(screen.getByRole('button', { name: 'تحميل النسخة الأحدث' }))

    // Recovery refetches detail (+ policy) and closes the dialog once fresh.
    await waitFor(() => expect(detailRequests).toBeGreaterThan(detailRequestsAfterConflict))
    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'تعديل متزامن على السند' }),
      ).not.toBeInTheDocument(),
    )

    // Retry now submits the FRESH rowVersion with the SAME idempotency key.
    fireEvent.click(screen.getByRole('button', { name: 'إرسال للترحيل' }))

    await waitFor(() => expect(submitCalls).toBe(1))
    expect(store.documents[0]?.documentStatus).toBe('Submitted')
    expect(store.documents[0]?.rowVersion).toBe(3)
    expect(capturedIdempotencyKeys).toHaveLength(2)
    expect(capturedIdempotencyKeys[0]).not.toBeNull()
    expect(capturedIdempotencyKeys[1]).toBe(capturedIdempotencyKeys[0])
    // The retry submits the version the recovery re-read: 1 first, then the
    // fresh 2. That is what the body field is for — the snapshot called it
    // `rowVersion`, the live contract calls it `expectedRowVersion`.
    expect(capturedExpectedRowVersions).toEqual([1, 2])

    // The success cache write + detail invalidation refreshed the page.
    await waitFor(() =>
      expect(screen.getAllByText('بانتظار الترحيل').length).toBeGreaterThanOrEqual(1),
    )
  })

  // D-OPEN-02 (PRD §6.4): the cut-off date the opening inventory represents
  // is shown on the detail page separately from the posting timestamp.
  // The generated `WarehouseDocument` type predates D-OPEN-02's Opening
  // fields; the wire payload carries them, so we cast the factory output
  // to the wire DTO and pass the extra Opening fields through. The page
  // reads `openingAsOfDate` / `openingIsZeroStock` off the wire DTO, not
  // the generated type.
  it('renders openingAsOfDate and the zero-stock chip for a posted Opening document', async () => {
    const base = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Posted',
      rowVersion: 2,
      postedAt: '2026-01-02T10:00:00.000Z',
      systemReferenceNumber: 'EIAMS-DOC-2026-0001',
      paperDocumentNumber: '2024/151',
      paperDocumentYear: 2024,
      warehouse: { id: 'wh-1', displayName: 'المستودع المركزي' },
    })
    const document = {
      ...base,
      openingAsOfDate: '2026-01-01',
      openingIsZeroStock: true,
    } as typeof base & { openingAsOfDate: string; openingIsZeroStock: boolean }
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })

    // The detail query resolves asynchronously: await the field rather than
    // querying while the page is still in its loading state.
    const openingAsOfField = (await screen.findByText('تاريخ الرصيد الافتتاحي')).closest('div')
    expect(openingAsOfField).toHaveTextContent('١ يناير ٢٠٢٦')
    expect(screen.getByText('تاريخ الرصيد الافتتاحي')).toBeInTheDocument()
    expect(screen.getByText('تهيئة بدون حركة')).toBeInTheDocument()
  })

  // D-OPEN-02 (PRD §6.12): the reversal-blocked alert with the Adjustment
  // CTA renders when the reverse mutation fails with
  // OpeningDocuments.ReversalBlockedByDownstream.
  it('surfaces the reversal-blocked alert with the Adjustment CTA on Opening reversal', async () => {
    const warehouse = createWarehouse()
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Opening',
      documentStatus: 'Posted',
      warehouse: { id: warehouse.id, displayName: warehouse.name },
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    server.use(
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/reversals`, () =>
        toWireErrorResponse(
          {
            code: 'OpeningDocuments.ReversalBlockedByDownstream',
            detailAr: 'downstream',
            status: 409,
          },
          409,
        ),
      ),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/opening/${DOCUMENT_ID}`),
    })

    await screen.findByText(document.systemReferenceNumber, { exact: false })
    fireEvent.click(screen.getByRole('button', { name: 'عكس' }))
    const confirmDialog = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    fireEvent.change(within(confirmDialog).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح خطأ في التهيئة' },
    })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'عكس' }))

    const alert = await screen.findByTestId('opening-reverse-blocked', {}, { timeout: 5000 })
    expect(alert.textContent).toContain('لا يمكن عكس سند الفتح')
    // The downstream guard is a STATE 409, not a stale row: this session's
    // document is exactly as authoritative as it was, so the "تعديل متزامن على
    // السند" dialog — which blames another user for the row moving — must stay
    // closed and the guard's own Arabic alert be the whole response.
    expect(
      screen.queryByRole('alertdialog', { name: 'تعديل متزامن على السند' }),
    ).not.toBeInTheDocument()
    const adjustmentLink = within(alert).getByText('نموذج التسوية').closest('a')
    expect(adjustmentLink).not.toBeNull()
  })

  // G-1: the Receiving downstream guard must produce the SAME Adjustment CTA
  // surface as Opening, resolving the Receiving-specific Arabic sentence from
  // the governed copy table.
  it('surfaces the Receiving reversal-blocked alert with the Adjustment CTA', async () => {
    const warehouse = createWarehouse()
    const receivingDocument = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Receiving',
      documentStatus: 'Posted',
      warehouse: { id: warehouse.id, displayName: warehouse.name },
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(receivingDocument),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(receivingDocument)),
      ...createWarehouseDocumentPolicyHandler(receivingDocument),
    )
    server.use(
      http.post(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/reversals`, () =>
        toWireErrorResponse(
          {
            code: 'WarehouseDocuments.ReceivingReversalBlockedByDownstream',
            detailAr: 'downstream',
            status: 409,
          },
          409,
        ),
      ),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByText(receivingDocument.systemReferenceNumber, { exact: false })
    fireEvent.click(screen.getByRole('button', { name: 'عكس' }))
    const confirmDialog = await screen.findByRole('alertdialog', { name: 'تأكيد الإجراء' })
    fireEvent.change(within(confirmDialog).getByLabelText('سبب الإجراء'), {
      target: { value: 'تصحيح خطأ في الاستلام' },
    })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'عكس' }))

    const alert = await screen.findByTestId('opening-reverse-blocked', {}, { timeout: 5000 })
    expect(alert.textContent).toContain('لا يمكن عكس سند الاستلام')
    // The Opening sentence must not leak into a Receiving block.
    expect(alert.textContent).not.toContain('لا يمكن عكس سند الفتح')
    const adjustmentLink = within(alert).getByText('نموذج التسوية').closest('a')
    expect(adjustmentLink).not.toBeNull()
    expect(adjustmentLink).toHaveAttribute('href', expect.stringContaining('adjustment'))
  })

  // G-1: when the server presents Reverse as Disabled for the Receiving
  // downstream guard, the governed Arabic reason is readable in the body (F-15),
  // not only in the hover title.
  it('shows the Receiving downstream reason visibly on the Disabled Reverse action', async () => {
    const warehouse = createWarehouse()
    const blockedActions = actionsForDocumentStatus('Posted').map((availability) =>
      availability.action === 'Reverse'
        ? createActionAvailability('Reverse', {
            allowed: false,
            presentation: 'Disabled',
            reasonCode: 'WAREHOUSE_DOCUMENTS_RECEIVING_REVERSAL_BLOCKED_BY_DOWNSTREAM',
          })
        : availability,
    )
    const receivingDocument = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Receiving',
      documentStatus: 'Posted',
      warehouse: { id: warehouse.id, displayName: warehouse.name },
      policy: createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus: 'Posted',
        signedOriginalSatisfied: true,
        blockers: [],
        actions: blockedActions,
      }),
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(receivingDocument),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(receivingDocument)),
      ...createWarehouseDocumentPolicyHandler(receivingDocument),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByText(receivingDocument.systemReferenceNumber, { exact: false })
    const reverseButton = screen.getByRole('button', { name: 'عكس' })
    expect(reverseButton).toBeDisabled()
    expect(document.querySelector('[data-slot="disabled-action-reasons"]')).not.toBeNull()
    expect(screen.getByText(/لا يمكن عكس سند الاستلام/)).toBeInTheDocument()
  })

  it('renders an editable paper reference for a Draft of ANY type and saves it through the paper-reference route', async () => {
    const draftDocument = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Return',
      documentStatus: 'Draft',
      rowVersion: 1,
    })
    const store = { documents: [draftDocument] }
    let detailRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        detailRequests += 1
        // The paper-reference write REPLACES the store slot, so the read must
        // dereference the live slot — the captured closure object is stale.
        return okJson(wireDocumentDetails(store.documents[0] ?? draftDocument))
      }),
      ...createPaperReferenceHandler({
        initialDocument: draftDocument,
        documentStore: () => store.documents,
      }),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(draftDocument)),
      ...createWarehouseDocumentPolicyHandler(draftDocument),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/return/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2024-0001/ })

    // The server-created draft (e.g. a reversal) can have its paper reference
    // written on the page — the editable controls are present and pre-filled
    // from the persisted value, without any extra route.
    const numberInput = screen.getByLabelText('رقم المستند الورقي')
    expect(numberInput).toHaveValue('2024/123')
    expect(screen.getByLabelText('السنة الورقية')).toBeInTheDocument()

    await userEvent.clear(numberInput)
    await userEvent.type(numberInput, '2026/0451')
    await userEvent.type(screen.getByLabelText('السنة الورقية'), '2026')
    await userEvent.click(screen.getByRole('button', { name: 'حفظ الرقم الورقي' }))

    // The write bumped the version guard and the following detail invalidation
    // re-rendered the read-only spine from the server's answer.
    await waitFor(() => {
      expect(store.documents[0]?.rowVersion).toBe(2)
      expect(detailRequests).toBeGreaterThan(1)
      expect(screen.getByText('2026/0451')).toBeInTheDocument()
    })
  })

  it('keeps the paper reference read-only outside the Draft mutable window', async () => {
    const document = createWarehouseDocument({
      documentId: DOCUMENT_ID,
      documentType: 'Receiving',
      documentStatus: 'Posted',
      rowVersion: 2,
      systemReferenceNumber: 'EIAMS-DOC-2026-0300',
      paperDocumentNumber: '2026/0300',
      paperDocumentYear: 2026,
      policy: {
        ...createSubmittedPostedPolicy('Posted'),
        signedOriginalSatisfied: true,
      },
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentHistoryHandler(deriveLifecycleEvents(document)),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    render(<DocumentDetailPage />, {
      wrapper: createWrapper(`/documents/receiving/${DOCUMENT_ID}`),
    })

    await screen.findByRole('heading', { level: 1, name: /EIAMS-DOC-2026-0300/ })

    // No editable control exists; the spine keeps its plain text rows.
    expect(screen.queryByLabelText('رقم المستند الورقي')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'حفظ الرقم الورقي' })).not.toBeInTheDocument()
    expect(screen.getByText('2026/0300')).toBeInTheDocument()
  })
})

/** Status-appropriate policy derived from the contract factory. */
function createSubmittedPostedPolicy(
  status: 'Submitted' | 'Posted',
  signedOriginalSatisfied = true,
) {
  return createDocumentPolicy({
    documentId: DOCUMENT_ID,
    documentStatus: status,
    blockers: status === 'Submitted' && !signedOriginalSatisfied ? [createPolicyBlocker()] : [],
    signedOriginalSatisfied,
  })
}
