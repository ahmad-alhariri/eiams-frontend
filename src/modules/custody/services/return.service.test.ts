import { createAxiosTransport } from '@/shared/api/axios-transport'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/shared/services/api.client', () => ({
  apiClient: { request: vi.fn() },
}))

import { apiClient } from '@/shared/services/api.client'
import type { ReturnEligibleItem } from '@/modules/custody/types/return.types'
import { createReturnService, MAX_RETURN_ELIGIBLE_PAGES } from './return.service'

const mockedRequest = vi.mocked(apiClient.request)

type SentConfig = {
  url?: string
  method?: string
  params?: Record<string, unknown>
  signal?: AbortSignal
}

function sentConfig(call = 0): SentConfig {
  return (mockedRequest.mock.calls[call]?.[0] ?? {}) as SentConfig
}

/** A wire paged envelope, which is what transport.requestPage reads. */
function pagedEnvelope(
  items: readonly unknown[],
  pagination: {
    page?: number
    pageSize?: number
    totalItems?: number
    totalPages?: number
  } = {},
) {
  const page = pagination.page ?? 1
  const pageSize = pagination.pageSize ?? 100
  const totalItems = pagination.totalItems ?? items.length
  const totalPages = pagination.totalPages ?? 1
  return {
    data: {
      success: true,
      data: items,
      pagination: {
        page,
        page_size: pageSize,
        total_items: totalItems,
        total_pages: totalPages,
        has_previous_page: page > 1,
        has_next_page: page < totalPages,
        total_count: totalItems,
      },
      meta: { request_id: 'r', timestamp: 't' },
    },
  } as never
}

const testTransport = createAxiosTransport(apiClient)

const ISSUE_DOC_ID = '33333333-3333-4333-8333-333333333333'
const ASSET_ID = '11111111-1111-4111-8111-111111111111'

const ELIGIBLE_ASSET = {
  subjectType: 'Asset',
  subjectId: ASSET_ID,
  materialId: '44444444-4444-4444-8444-444444444444',
  materialNameAr: 'حاسوب مكتبي',
  materialNameEn: 'Desktop Computer',
  materialCode: 'IT-HW-PC-001',
  materialKind: 'Asset',
  trackingType: 'Serial',
  serialNumber: 'SN-889900',
  assetNumber: 'AST-2026-0001',
  availableQuantity: 1,
  issuedQuantity: 1,
} as const

/** A distinct eligible asset, so duplicates are measurable by subjectId. */
function eligibleRow(sequence: number): ReturnEligibleItem {
  return {
    ...ELIGIBLE_ASSET,
    subjectId: `00000000-0000-4000-8000-${sequence.toString(16).padStart(12, '0')}`,
    assetNumber: `AST-2026-${sequence.toString().padStart(4, '0')}`,
  }
}

function rows(from: number, count: number): ReturnEligibleItem[] {
  return Array.from({ length: count }, (_, index) => eligibleRow(from + index))
}

beforeEach(() => {
  mockedRequest.mockReset()
})

describe('return.service (FIX-R2 / D-INT-02 handwritten contract)', () => {
  it('lists eligible items with the original-issue id as a query param', async () => {
    mockedRequest.mockResolvedValue(pagedEnvelope([ELIGIBLE_ASSET]))
    const service = createReturnService(testTransport)

    const page = await service.listEligibleItems(ISSUE_DOC_ID)

    expect(sentConfig()).toMatchObject({
      url: '/returns/eligible-items',
      method: 'GET',
      params: { originalIssueDocumentId: ISSUE_DOC_ID, page: 1, pageSize: 100 },
    })
    expect(page.items[0]).toEqual(ELIGIBLE_ASSET)
  })

  it('sends one-based page and clamps pageSize into the backend [1,100] range', async () => {
    mockedRequest.mockResolvedValue(pagedEnvelope([]))
    const service = createReturnService(testTransport)

    await service.listEligibleItems(ISSUE_DOC_ID, 2, 150)
    expect(sentConfig().params).toEqual({
      originalIssueDocumentId: ISSUE_DOC_ID,
      page: 2,
      pageSize: 100,
    })

    await service.listEligibleItems(ISSUE_DOC_ID, 0, 0)
    expect(sentConfig(1).params).toEqual({
      originalIssueDocumentId: ISSUE_DOC_ID,
      page: 1,
      pageSize: 1,
    })
  })

  it('carries the caller abort signal on a read, so a superseded read can cancel', async () => {
    mockedRequest.mockResolvedValue(pagedEnvelope([]))
    const service = createReturnService(testTransport)
    const controller = new AbortController()

    await service.listEligibleItems(ISSUE_DOC_ID, 1, 100, { signal: controller.signal })

    expect(sentConfig().signal).toBe(controller.signal)
  })

  describe('listAllEligibleItems (FQ13 bounded page walk)', () => {
    it('returns exactly 250 items spread across 3 pages, in server order', async () => {
      const all = rows(1, 250)
      const total = { totalItems: 250, totalPages: 3 }
      mockedRequest
        .mockResolvedValueOnce(
          pagedEnvelope(all.slice(0, 100), { page: 1, pageSize: 100, ...total }),
        )
        .mockResolvedValueOnce(
          pagedEnvelope(all.slice(100, 200), { page: 2, pageSize: 100, ...total }),
        )
        .mockResolvedValueOnce(pagedEnvelope(all.slice(200), { page: 3, pageSize: 100, ...total }))
      const service = createReturnService(testTransport)

      const result = await service.listAllEligibleItems(ISSUE_DOC_ID)

      expect(result.items).toHaveLength(250)
      expect(result.items.map((item) => item.subjectId)).toEqual(all.map((item) => item.subjectId))
      expect(new Set(result.items.map((item) => item.subjectId)).size).toBe(250)
      expect(result.totalItems).toBe(250)
      expect(result.totalPages).toBe(3)
      expect(result.isTruncated).toBe(false)
      expect(mockedRequest).toHaveBeenCalledTimes(3)
      expect(
        mockedRequest.mock.calls.map(([config]) => (config as SentConfig).params?.['page']),
      ).toEqual([1, 2, 3])
      expect(
        mockedRequest.mock.calls.map(([config]) => (config as SentConfig).params?.['pageSize']),
      ).toEqual([100, 100, 100])
    })

    it('stops at the page cap and reports truncation instead of silently hiding the rest', async () => {
      for (let page = 1; page <= 12; page += 1) {
        mockedRequest.mockResolvedValueOnce(
          pagedEnvelope(rows((page - 1) * 100 + 1, 100), {
            page,
            pageSize: 100,
            totalItems: 1200,
            totalPages: 12,
          }),
        )
      }
      const service = createReturnService(testTransport)

      const result = await service.listAllEligibleItems(ISSUE_DOC_ID)

      expect(mockedRequest).toHaveBeenCalledTimes(MAX_RETURN_ELIGIBLE_PAGES)
      expect(result.items).toHaveLength(1000)
      expect(result.totalItems).toBe(1200)
      expect(result.totalPages).toBe(12)
      expect(result.isTruncated).toBe(true)
    })

    it('does not duplicate a repeated subject and stops when the server repeats a page', async () => {
      const repeated = rows(1, 100)
      for (let page = 1; page <= 2; page += 1) {
        mockedRequest.mockResolvedValueOnce(
          pagedEnvelope(repeated, {
            page,
            pageSize: 100,
            // Inconsistent totals: the server claims 5 pages but repeats page 1.
            totalItems: 500,
            totalPages: 5,
          }),
        )
      }
      const service = createReturnService(testTransport)

      const result = await service.listAllEligibleItems(ISSUE_DOC_ID)

      expect(mockedRequest).toHaveBeenCalledTimes(2)
      expect(result.items).toHaveLength(100)
      expect(new Set(result.items.map((item) => item.subjectId)).size).toBe(100)
      expect(result.isTruncated).toBe(true)
    })

    it('rejects the whole read when a later page fails, never returning partial rows', async () => {
      mockedRequest
        .mockResolvedValueOnce(
          pagedEnvelope(rows(1, 100), {
            page: 1,
            pageSize: 100,
            totalItems: 250,
            totalPages: 3,
          }),
        )
        .mockRejectedValueOnce(new Error('page 2 failed'))
      const service = createReturnService(testTransport)

      await expect(service.listAllEligibleItems(ISSUE_DOC_ID)).rejects.toThrow('page 2 failed')
      expect(mockedRequest).toHaveBeenCalledTimes(2)
    })

    it('resolves an empty Issue in one request without claiming truncation', async () => {
      mockedRequest.mockResolvedValue(pagedEnvelope([]))
      const service = createReturnService(testTransport)

      const result = await service.listAllEligibleItems(ISSUE_DOC_ID)

      expect(result).toEqual({ items: [], totalItems: 0, totalPages: 1, isTruncated: false })
      expect(mockedRequest).toHaveBeenCalledTimes(1)
    })

    it('carries the caller abort signal on every page of the walk', async () => {
      const total = { totalItems: 250, totalPages: 3 }
      mockedRequest
        .mockResolvedValueOnce(pagedEnvelope(rows(1, 100), { page: 1, pageSize: 100, ...total }))
        .mockResolvedValueOnce(pagedEnvelope(rows(101, 100), { page: 2, pageSize: 100, ...total }))
        .mockResolvedValueOnce(pagedEnvelope(rows(201, 50), { page: 3, pageSize: 100, ...total }))
      const service = createReturnService(testTransport)
      const controller = new AbortController()

      await service.listAllEligibleItems(ISSUE_DOC_ID, { signal: controller.signal })

      expect(mockedRequest.mock.calls.map(([config]) => (config as SentConfig).signal)).toEqual([
        controller.signal,
        controller.signal,
        controller.signal,
      ])
    })
  })
})
