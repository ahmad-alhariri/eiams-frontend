import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http } from 'msw'
import { type PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UpsertTransferInfoRequest } from '@/shared/documents/types/document-wire.types'
import { createQueryClient } from '@/shared/services/query.client'
import { okJson } from '@/test/msw/envelope'
import { createWarehouseDocument, fixtureUuid } from '@/test/msw/factories'
import { wireDocumentDetails, wirePolicy } from '@/test/msw/document-wire-fixtures'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import { useUpsertTransferInfoMutation } from './use-document-transfer-info'
import {
  useDocumentDetailQuery,
  useDocumentPolicyQuery,
  useTransferDestinationsQuery,
} from './use-document-queries'

const API_BASE_URL = '/api/v1'
const DOCUMENT_ID = fixtureUuid(160)
const DESTINATION_WAREHOUSE_ID = fixtureUuid(31)
const TRANSFER_REASON = 'تغطية احتياج الفرع الشمالي'

function createWrapper() {
  const client = createQueryClient()
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('useUpsertTransferInfoMutation', () => {
  it('writes the exact TransferInfo body and invalidates detail, policy and destinations', async () => {
    const wrapper = createWrapper()
    const detail = wireDocumentDetails(
      createWarehouseDocument({
        documentId: DOCUMENT_ID,
        documentStatus: 'Draft',
        documentType: 'Transfer',
        rowVersion: 4,
        transferInfo: {
          destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
          // Fixture-only member: the wire projection drops it, which is
          // exactly why the picker needs a resolved label (N-01).
          destinationWarehouseName: 'مستودع الفرع الشمالي',
          transferReason: TRANSFER_REASON,
        },
      }),
    )
    const policy = wirePolicy({ documentId: DOCUMENT_ID })
    const counters = { detail: 0, policy: 0, destinations: 0 }
    let receivedBody: unknown

    server.use(
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}`, () => {
        counters.detail += 1
        return okJson(detail)
      }),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/policy`, () => {
        counters.policy += 1
        return okJson(policy)
      }),
      http.get(`${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/transfer-destinations`, () => {
        counters.destinations += 1
        return okJson([
          { id: DESTINATION_WAREHOUSE_ID, name: 'مستودع الفرع الشمالي', code: 'WD-02' },
        ])
      }),
      http.put(
        `${API_BASE_URL}/warehouse-documents/${DOCUMENT_ID}/transfer-info`,
        async ({ request }) => {
          receivedBody = await request.json()
          // `EmptyResponse`: the caller re-reads rather than trusting a local copy.
          return okJson({})
        },
      ),
    )

    renderHook(() => useDocumentDetailQuery(DOCUMENT_ID), { wrapper })
    renderHook(() => useDocumentPolicyQuery(DOCUMENT_ID), { wrapper })
    renderHook(() => useTransferDestinationsQuery(DOCUMENT_ID), { wrapper })

    await waitFor(() => {
      expect(counters.detail).toBe(1)
      expect(counters.policy).toBe(1)
      expect(counters.destinations).toBe(1)
    })

    const request: UpsertTransferInfoRequest = {
      destinationWarehouseId: DESTINATION_WAREHOUSE_ID,
      transferReason: TRANSFER_REASON,
      expectedRowVersion: 4,
    }
    const mutation = renderHook(() => useUpsertTransferInfoMutation(DOCUMENT_ID), { wrapper })
    act(() => mutation.result.current.mutate(request))

    await waitFor(() => expect(mutation.result.current.isSuccess).toBe(true))
    expect(receivedBody).toEqual(request)
    await waitFor(() => {
      expect(counters.detail).toBe(2)
      expect(counters.policy).toBe(2)
      expect(counters.destinations).toBe(2)
    })
  })
})
