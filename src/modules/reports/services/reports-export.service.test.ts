import { HttpResponse, http } from 'msw'
import { describe, expect, it } from 'vitest'

import type { ApiPage } from '@/shared/api/api-contracts'
import type { ApiRequest, ApiTransport } from '@/shared/api/api-transport'
import type {
  ReportExportFilters,
  ReportExportType,
} from '@/modules/reports/services/reports-export.service'
import {
  createReportsExportService,
  reportsExportService,
} from '@/modules/reports/services/reports-export.service'
import { server } from '@/test/msw/server'

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/**
 * A recording `ApiTransport` double. It records the `ApiRequest` the service
 * builds — path, method and query — and answers `requestBlob` with a CSV
 * Blob, mirroring the backend's synchronous `text/csv` file response.
 */
interface RecordingTransport {
  readonly transport: ApiTransport
  readonly requests: readonly ApiRequest[]
  readonly blob: Blob
}

function createRecordingTransport(): RecordingTransport {
  const requests: ApiRequest[] = []
  const blob = new Blob(['a,b\n1,2\n'], { type: 'text/csv; charset=utf-8' })

  return {
    blob,
    requests,
    transport: {
      async request<TResponse>(_request: ApiRequest): Promise<TResponse> {
        void _request
        throw new Error('reports-export.service never requests a JSON payload.')
      },
      async requestPage<TItem>(_request: Readonly<ApiRequest>): Promise<ApiPage<TItem>> {
        void _request
        throw new Error('reports-export.service never requests a page.')
      },
      async requestEmpty(_request: Readonly<ApiRequest>): Promise<void> {
        void _request
        throw new Error('reports-export.service never requests an empty body.')
      },
      async requestBlob(request: Readonly<ApiRequest>): Promise<Blob> {
        requests.push(request)
        return blob
      },
    },
  }
}

const API_BASE_URL = '/api/v1'

const CSV_BODY = 'code,name\nIT-1,حاسوب\n'

function csvResponse() {
  return new HttpResponse(CSV_BODY, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'X-Export-Row-Limit': '10000',
      'X-Export-Total-Rows': '1',
      'X-Export-Row-Count': '1',
    },
  })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('reports-export.service', () => {
  describe('exportReport (recording transport)', () => {
    it('requests a CSV blob from the inventory export path', async () => {
      const { transport, requests, blob } = createRecordingTransport()
      const service = createReportsExportService(transport)

      const result = await service.exportReport('inventory', { warehouseId: 'wh-001' })

      expect(result).toBe(blob)
      expect(result.type).toBe('text/csv; charset=utf-8')
      expect(requests.at(-1)?.path).toBe('/reports/inventory/export')
      expect(requests.at(-1)?.method).toBe('GET')
      expect(requests.at(-1)?.query).toEqual({ format: 'csv', warehouseId: 'wh-001' })
    })

    it('sends only the keys the assets endpoint binds, even when extras are given', async () => {
      const { transport, requests } = createRecordingTransport()
      const service = createReportsExportService(transport)

      const filters: ReportExportFilters = {
        warehouseId: 'wh-001',
        status: 'InStock',
        materialId: 'mat-1',
        search: 'حاسوب',
        fromUtc: '2026-01-01T00:00:00.000Z',
        toUtc: '2026-01-31T00:00:00.000Z',
        movementType: 'Receipt',
      }

      await service.exportReport('assets', filters)

      expect(requests.at(-1)?.path).toBe('/reports/assets/export')
      expect(requests.at(-1)?.query).toEqual({
        format: 'csv',
        warehouseId: 'wh-001',
        status: 'InStock',
      })
    })

    it('renames the date window to the backend fromUtc/toUtc names for count-adjustments', async () => {
      const { transport, requests } = createRecordingTransport()
      const service = createReportsExportService(transport)

      await service.exportReport('count-adjustments', {
        warehouseId: 'wh-001',
        fromUtc: '2026-01-01T00:00:00.000Z',
        toUtc: '2026-01-31T23:59:59.000Z',
        search: 'must-not-be-sent',
      })

      expect(requests.at(-1)?.path).toBe('/reports/count-adjustments/export')
      expect(requests.at(-1)?.query).toEqual({
        format: 'csv',
        warehouseId: 'wh-001',
        fromUtc: '2026-01-01T00:00:00.000Z',
        toUtc: '2026-01-31T23:59:59.000Z',
      })
      expect(requests.at(-1)?.query).not.toHaveProperty('dateFrom')
      expect(requests.at(-1)?.query).not.toHaveProperty('dateTo')
    })

    it('sends only defined filters', async () => {
      const { transport, requests } = createRecordingTransport()
      const service = createReportsExportService(transport)

      await service.exportReport('documents', { warehouseId: 'wh-001' })

      expect(requests.at(-1)?.query).toEqual({ format: 'csv', warehouseId: 'wh-001' })
      expect(requests.at(-1)?.query).not.toHaveProperty('documentType')
      expect(requests.at(-1)?.query).not.toHaveProperty('fromUtc')
    })

    it('uses the movements path and forwards only movements keys', async () => {
      const { transport, requests } = createRecordingTransport()
      const service = createReportsExportService(transport)

      await service.exportReport('movements', {
        warehouseId: 'wh-001',
        materialId: 'mat-1',
        movementType: 'Issue',
        fromUtc: '2026-01-01T00:00:00.000Z',
        toUtc: '2026-01-31T00:00:00.000Z',
        status: 'Posted',
        documentType: 'Issue',
      })

      expect(requests.at(-1)?.path).toBe('/inventory/movements/export')
      expect(requests.at(-1)?.query).toEqual({
        format: 'csv',
        warehouseId: 'wh-001',
        materialId: 'mat-1',
        movementType: 'Issue',
        fromUtc: '2026-01-01T00:00:00.000Z',
        toUtc: '2026-01-31T00:00:00.000Z',
      })
    })
  })

  describe('exportReport (MSW, real transport)', () => {
    const cases: ReadonlyArray<{
      reportType: ReportExportType
      path: string
      filters: ReportExportFilters
      expectedSearch: string
    }> = [
      {
        reportType: 'count-adjustments',
        path: `${API_BASE_URL}/reports/count-adjustments/export`,
        filters: {
          warehouseId: 'wh-001',
          fromUtc: '2026-01-01T00:00:00.000Z',
          toUtc: '2026-01-31T23:59:59.000Z',
        },
        expectedSearch:
          '?format=csv&warehouseId=wh-001&fromUtc=2026-01-01T00:00:00.000Z&toUtc=2026-01-31T23:59:59.000Z',
      },
      {
        reportType: 'documents',
        path: `${API_BASE_URL}/reports/documents/export`,
        filters: {
          warehouseId: 'wh-002',
          documentType: 'Issue',
          status: 'Posted',
          fromUtc: '2026-02-01T00:00:00.000Z',
          toUtc: '2026-02-28T00:00:00.000Z',
        },
        expectedSearch:
          '?format=csv&warehouseId=wh-002&documentType=Issue&status=Posted&fromUtc=2026-02-01T00:00:00.000Z&toUtc=2026-02-28T00:00:00.000Z',
      },
    ]

    for (const { reportType, path, filters, expectedSearch } of cases) {
      it(`carries the exact query string the ${reportType} table shows`, async () => {
        const seen: string[] = []
        server.use(
          http.get(path, ({ request }) => {
            seen.push(new URL(request.url).search)
            return csvResponse()
          }),
        )

        const blob = await reportsExportService.exportReport(reportType, filters)

        expect(seen).toEqual([expectedSearch])
        expect(await blob.text()).toBe(CSV_BODY)
      })
    }

    it('still omits undefined filters over the wire', async () => {
      const seen: string[] = []
      server.use(
        http.get(`${API_BASE_URL}/reports/inventory/export`, ({ request }) => {
          seen.push(new URL(request.url).search)
          return csvResponse()
        }),
      )

      await reportsExportService.exportReport('inventory', { warehouseId: 'wh-009' })

      expect(seen).toEqual(['?format=csv&warehouseId=wh-009'])
    })

    it('rejects (does not resolve a file) when the server answers an error envelope', async () => {
      server.use(
        http.get(`${API_BASE_URL}/reports/assets/export`, () =>
          HttpResponse.json(
            {
              success: false,
              error: {
                code: 'FORBIDDEN',
                message: 'Forbidden.',
                details: null,
                request_id: 'test-request-id',
              },
            },
            { status: 403 },
          ),
        ),
      )

      await expect(reportsExportService.exportReport('assets')).rejects.toBeTruthy()
    })
  })
})
