import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import { createQueryClient } from '@/shared/services/query.client'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { okJson } from '@/test/msw/envelope'
import {
  createDocumentPolicy,
  createMaterial,
  createOperationalAdvisory,
  createSessionRole,
  createSessionScope,
  createSessionUser,
  createWarehouseCapability,
  createWarehouseDocument,
  createWarehouseDocumentLine,
  fixtureUuid,
} from '@/test/msw/factories'
import {
  createWarehouseDocumentDetailHandler,
  createWarehouseDocumentPolicyHandler,
  toWirePolicy,
} from '@/test/msw/warehouse-document-handlers'
import { server } from '@/test/msw/server'

/** Mutable session-scope mock; tests swap the effective permissionCodes. */
const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import { useDocumentPolicyGate } from './use-document-policy-gate'

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = fixtureUuid(200)
const WAREHOUSE_ID = fixtureUuid(30)
const DOMAIN_ID = fixtureUuid(20)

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

function createWrapper(permissionCodes: readonly string[] = ALL_DOCUMENT_CODES) {
  const client = createQueryClient()
  client.setQueryData(authSessionQueryKey, sessionWith(permissionCodes))
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

function issueDocument(
  overrides: {
    lines?: ReturnType<typeof createWarehouseDocumentLine>[]
    policy?: ReturnType<typeof createDocumentPolicy>
    status?: 'Draft' | 'Submitted'
  } = {},
) {
  const documentStatus = overrides.status ?? 'Submitted'
  return createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentType: 'Issue',
    documentStatus,
    lines: overrides.lines ?? [
      createWarehouseDocumentLine({
        lineId: fixtureUuid(201),
        material: createMaterial({ code: 'OFF-SUP-A4', nameAr: 'ورق تصوير A4' }),
        quantity: 25,
        availableBalance: 12,
      }),
    ],
    warehouse: { id: WAREHOUSE_ID, displayName: 'مستودع الفرع — حلب' },
    policy:
      overrides.policy ??
      createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus,
        signedOriginalSatisfied: true,
      }),
  })
}

/** A submitted Transfer whose policy presents Post as Enabled. */
function transferDocument() {
  const documentStatus = 'Submitted' as const
  return createWarehouseDocument({
    documentId: DOCUMENT_ID,
    documentType: 'Transfer',
    documentStatus,
    transferInfo: {
      destinationWarehouseId: fixtureUuid(31),
      destinationWarehouseName: 'مستودع الفرع الشمالي',
      transferReason: 'تغطية احتياج',
    },
    warehouse: { id: WAREHOUSE_ID, displayName: 'مستودع الفرع — حلب' },
    policy: createDocumentPolicy({
      documentId: DOCUMENT_ID,
      documentStatus,
      signedOriginalSatisfied: true,
    }),
  })
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('useDocumentPolicyGate', () => {
  it('composes detail and policy, and supports the composed refetch', async () => {
    const document = issueDocument()
    let policyRequests = 0
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () => {
        policyRequests += 1
        return okJson(toWirePolicy(document))
      }),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.preflight).not.toBeNull())

    expect(result.current.document?.id).toBe(DOCUMENT_ID)
    expect(result.current.policy?.status).toBe('Submitted')
    // The real detail read carries no balance on a line, so the balance gate is
    // INDETERMINATE for a server-loaded document — a neutral note, never a block.
    // The authoritative ceiling is the server's own `InsufficientQuantity`
    // policy blocker at post time.
    expect(result.current.preflight?.status).toBe('warn')
    expect(result.current.preflight?.gates.find((gate) => gate.gate === 'balance')).toEqual({
      gate: 'balance',
      status: 'unknown',
      messageAr: 'لا يتوفر رصيد حي لهذه المادة حالياً.',
      blockerCode: null,
    })

    const before = policyRequests
    await result.current.refetch()
    await waitFor(() => expect(policyRequests).toBeGreaterThan(before))
  })

  it('blocks on a draft line whose quantity exceeds the balance the form carries', async () => {
    const document = issueDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
      http.get(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/capabilities`, () =>
        okJson([createWarehouseCapability({ warehouseId: WAREHOUSE_ID })]),
      ),
    )

    // Edit-form draft lines DO carry a balance and a domain id, which is the
    // only way the client-side ceiling can resolve to anything but `unknown`.
    const draftLines = [
      {
        quantity: 25,
        availableBalance: 12,
        materialDomainId: DOMAIN_ID,
        materialNameAr: 'ورق تصوير A4',
      },
    ]
    // The capability path goes through the injected production binding now
    // that the shared gate no longer imports the module hook itself.
    const { result } = renderHook(
      () =>
        useDocumentPolicyGate(DOCUMENT_ID, {
          lines: draftLines,
          capabilityValidation: useWarehouseCapabilityValidation,
        }),
      {
        wrapper: createWrapper(),
      },
    )

    await waitFor(() => expect(result.current.preflight).not.toBeNull())

    expect(result.current.preflight?.status).toBe('blocked')
    expect(result.current.preflight?.gates.find((gate) => gate.gate === 'balance')).toEqual({
      gate: 'balance',
      status: 'blocked',
      messageAr: 'الكمية المطلوبة (٢٥) تتجاوز الرصيد المتاح (١٢) للمادة «ورق تصوير A4».',
      blockerCode: null,
    })
  })

  it('passes ActiveSoftFreeze advisories through without ever blocking the preflight', async () => {
    const document = issueDocument({
      lines: [
        createWarehouseDocumentLine({
          lineId: fixtureUuid(201),
          material: createMaterial({ code: 'OFF-SUP-A4', nameAr: 'ورق تصوير A4' }),
          quantity: 6,
          availableBalance: 12,
        }),
      ],
      policy: createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus: 'Submitted',
        signedOriginalSatisfied: true,
        advisories: [
          createOperationalAdvisory({
            countReference: 'JRY-2026-014',
            messageAr: 'هناك جرد نشط يغطي نطاق هذا المستودع.',
            scopeSummaryAr: 'يشمل مستودع الفرع — حلب',
            warehouseId: WAREHOUSE_ID,
          }),
        ],
      }),
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.preflight).not.toBeNull())

    expect(result.current.preflight?.status).not.toBe('blocked')
    expect(result.current.preflight?.advisories).toHaveLength(1)
    expect(result.current.preflight?.advisories[0]?.code).toBe('ActiveSoftFreeze')
    // The wire advisory is `{ code, message, countId, warehouseId }` — English
    // prose, no `messageAr`. The UI resolves Arabic from the code.
    expect(result.current.preflight?.advisories[0]?.message).toBe(
      'هناك جرد نشط يغطي نطاق هذا المستودع.',
    )
    expect(result.current.preflight?.gates).not.toContainEqual(
      expect.objectContaining({ status: 'blocked' }),
    )
  })

  it('blocks the preflight when the warehouse lacks the capability for a draft line domain', async () => {
    const document = issueDocument({
      status: 'Draft',
      lines: [],
      policy: createDocumentPolicy({
        documentId: DOCUMENT_ID,
        documentStatus: 'Draft',
        signedOriginalSatisfied: false,
      }),
    })
    const capability = createWarehouseCapability({
      warehouseId: WAREHOUSE_ID,
      operations: ['Receiving'],
    })
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
      http.get(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/capabilities`, () =>
        okJson([capability]),
      ),
    )

    const draftLines = [
      {
        quantity: 2,
        availableBalance: 10,
        materialDomainId: DOMAIN_ID,
        materialNameAr: 'حبر طابعة',
      },
    ]
    // The capability path goes through the injected production binding now
    // that the shared gate no longer imports the module hook itself.
    const { result } = renderHook(
      () =>
        useDocumentPolicyGate(DOCUMENT_ID, {
          lines: draftLines,
          capabilityValidation: useWarehouseCapabilityValidation,
        }),
      { wrapper: createWrapper() },
    )

    await waitFor(() => expect(result.current.preflight).not.toBeNull())
    await waitFor(() =>
      expect(
        result.current.preflight?.gates.find((gate) => gate.gate === 'capability')?.status,
      ).toBe('blocked'),
    )

    expect(result.current.preflight?.status).toBe('blocked')
    // The shipped capability sentence. The retired per-domain phrasing
    // ("المستودع لا يمتلك قدرة \"صرف\" لمجال \"تقنية المعلومات\".") came from the
    // capability evaluator that interpolated the operation AND the domain name;
    // `useWarehouseCapabilityValidation` now emits one domain-agnostic sentence
    // (`use-warehouse-capability-validation.ts:93`), which is what
    // `opening-document-form-page.test.tsx` already pins. Production copy is not
    // the thing under test here, so the expectation moves to the shipped string.
    expect(
      result.current.preflight?.gates.find((gate) => gate.gate === 'capability')?.messageAr,
    ).toBe('العملية صرف غير مدعومة لهذا المستودع والمجال المطلوبين.')
  })

  it('composes policy presentation and permission into decisions and canSubmit/canPost', async () => {
    const document = issueDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    // Submitted policy: Submit is Disabled by the server, Post is Enabled.
    expect(result.current.decision('Submit').presentation).toBe('Disabled')
    // F-15: the server's own Arabic `reason` (mirrored by the fixture from
    // `PolicyReasonAr`) is preferred; the wire reason CODE
    // (`WAREHOUSE_DOCUMENTS_NOT_EDITABLE`) is only the fallback.
    expect(result.current.decision('Submit').reasonAr).toBe('المستند مُرسل بالفعل.')
    expect(result.current.decision('Post').presentation).toBe('Enabled')
    expect(result.current.canSubmit).toBe(false)
    expect(result.current.canPost).toBe(true)
  })

  it('hides actions the session permission set does not allow', async () => {
    const document = issueDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(['document.view']),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    expect(result.current.decision('Post')).toEqual({ presentation: 'Hidden', reasonAr: null })
    expect(result.current.canPost).toBe(false)
    expect(result.current.canSubmit).toBe(false)
  })

  it('permits Post for a Transfer document under the opt-in document.transfer.post (FQ12)', async () => {
    const document = transferDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(['document.view', 'document.transfer.post']),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    expect(result.current.document?.documentType).toBe('Transfer')
    expect(result.current.decision('Post').presentation).toBe('Enabled')
    expect(result.current.canPost).toBe(true)
    // The opt-in is Post-only: the session holds no other document grant, so
    // every other action stays Hidden.
    expect(result.current.decision('Submit').presentation).toBe('Hidden')
    expect(result.current.decision('Reject').presentation).toBe('Hidden')
  })

  it('hides Post for a Transfer document when neither post grant is held', async () => {
    const document = transferDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(['document.view']),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    expect(result.current.decision('Post')).toEqual({ presentation: 'Hidden', reasonAr: null })
    expect(result.current.canPost).toBe(false)
  })

  it('keeps the legacy document.post path for Transfer documents', async () => {
    const document = transferDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(['document.view', 'document.post']),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    expect(result.current.decision('Post').presentation).toBe('Enabled')
    expect(result.current.canPost).toBe(true)
  })

  it('does not widen non-transfer documents with document.transfer.post', async () => {
    const document = issueDocument()
    server.use(
      ...createWarehouseDocumentDetailHandler(document),
      ...createWarehouseDocumentPolicyHandler(document),
    )

    const { result } = renderHook(() => useDocumentPolicyGate(DOCUMENT_ID), {
      wrapper: createWrapper(['document.view', 'document.transfer.post']),
    })

    await waitFor(() => expect(result.current.policy).not.toBeNull())

    expect(result.current.decision('Post')).toEqual({ presentation: 'Hidden', reasonAr: null })
    expect(result.current.canPost).toBe(false)
  })
})
