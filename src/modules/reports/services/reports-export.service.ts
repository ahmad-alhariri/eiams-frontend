/**
 * Reports export service.
 *
 * The backend implements five synchronous CSV export endpoints, each returning
 * a raw `text/csv; charset=utf-8` file (`Results.File(...)` in
 * `Web.Api/Infrastructure/CsvExportHttpResult.cs`):
 *
 *   GET /reports/inventory/export          — warehouseId, materialId, search, format
 *   GET /reports/assets/export             — warehouseId, status, format
 *   GET /reports/count-adjustments/export  — warehouseId, fromUtc, toUtc, format
 *   GET /reports/documents/export          — warehouseId, documentType, status, fromUtc, toUtc, format
 *   GET /inventory/movements/export        — warehouseId, materialId, documentId, movementType,
 *                                            fromUtc, toUtc, search, sortBy, sortDirection, format
 *
 * CSV is the only supported format: any other `format` value is rejected with
 * `400 Reports.ExportFormatInvalid`. There is no asynchronous export job on
 * the backend — every endpoint answers the file directly (200) or an ordinary
 * API error envelope (400/401/403/422).
 *
 * Export is scope-bound; the caller MUST forward the same filter parameters
 * applied to the on-screen report (with backend names, e.g. `fromUtc` /
 * `toUtc`). Only the keys an endpoint binds are ever sent; the server enforces
 * scope.
 */

import type { AssetCurrentStatus } from '@/modules/asset/types/asset.types'
import type { MovementType } from '@/modules/inventory/types/inventory.api-types'
import type { DocumentStatus, DocumentType } from '@/shared/documents/types/document-wire.types'
import type { ApiTransport } from '@/shared/api/api-transport'
import { apiTransport } from '@/shared/api/transport'

export type ReportExportType =
  'inventory' | 'assets' | 'count-adjustments' | 'movements' | 'documents'

/**
 * Filters with the backend's parameter names. Which keys a given report type
 * actually sends is decided in `toExportQueryParams` below — a filter this
 * type declares but an endpoint does not bind is never forwarded to it.
 */
export interface ReportExportFilters {
  readonly warehouseId?: string
  readonly materialId?: string
  readonly documentId?: string
  readonly search?: string
  /** Asset exports: `AssetCurrentStatus`; document exports: `DocumentStatus`. */
  readonly status?: AssetCurrentStatus | DocumentStatus
  readonly documentType?: DocumentType
  readonly movementType?: MovementType
  /** ISO 8601 date-time (`DateTimeOffset` on the wire). */
  readonly fromUtc?: string
  /** ISO 8601 date-time (`DateTimeOffset` on the wire). */
  readonly toUtc?: string
  readonly sortBy?: string
  readonly sortDirection?: string
}

/** The wire query shape every `ApiRequest` accepts; see `reports.service.ts`. */
type ExportQueryParams = Readonly<Record<string, string | number | boolean | undefined>>

const EXPORT_PATHS: Record<ReportExportType, string> = {
  inventory: '/reports/inventory/export',
  assets: '/reports/assets/export',
  'count-adjustments': '/reports/count-adjustments/export',
  movements: '/inventory/movements/export',
  documents: '/reports/documents/export',
} as const

/**
 * Builds the query for one report type from ONLY the keys its endpoint binds
 * (`Export*ReportCsvController.cs` / `ExportStockMovementsCsvController.cs`):
 *
 * - inventory:          warehouseId, materialId, search
 * - assets:             warehouseId, status
 * - count-adjustments:  warehouseId, fromUtc, toUtc
 * - documents:          warehouseId, documentType, status, fromUtc, toUtc
 * - movements:          warehouseId, materialId, documentId, movementType,
 *                       fromUtc, toUtc, search, sortBy, sortDirection
 *
 * `format=csv` is always sent (the only format the server accepts). Filters
 * that are unset — or empty strings, which no endpoint binds meaningfully —
 * are omitted entirely so the export carries exactly the scope the on-screen
 * report was built from.
 */
function toExportQueryParams(
  reportType: ReportExportType,
  filters?: ReportExportFilters,
): ExportQueryParams {
  const pick = (...keys: ReadonlyArray<keyof ReportExportFilters>): ExportQueryParams => {
    const query: Record<string, string | number | boolean | undefined> = { format: 'csv' }
    for (const key of keys) {
      const value = filters?.[key]
      if (value !== undefined && value !== '') {
        query[key] = value
      }
    }
    return query
  }

  switch (reportType) {
    case 'inventory':
      return pick('warehouseId', 'materialId', 'search')
    case 'assets':
      return pick('warehouseId', 'status')
    case 'count-adjustments':
      return pick('warehouseId', 'fromUtc', 'toUtc')
    case 'documents':
      return pick('warehouseId', 'documentType', 'status', 'fromUtc', 'toUtc')
    case 'movements':
      return pick(
        'warehouseId',
        'materialId',
        'documentId',
        'movementType',
        'fromUtc',
        'toUtc',
        'search',
        'sortBy',
        'sortDirection',
      )
  }
}

export interface ReportsExportService {
  /**
   * Downloads one report as a CSV Blob from its synchronous export endpoint.
   * Failures reject with the transport's normalized error (the backend's API
   * error envelope), never as a partial file.
   */
  exportReport: (reportType: ReportExportType, filters?: ReportExportFilters) => Promise<Blob>
}

/**
 * Contract-only export transport. Takes the shared `ApiTransport`, never an
 * `AxiosInstance` (`docs/feature-service-composition-standard.md`). The CSV
 * body is fetched with `requestBlob`, the blob-capable method of the shared
 * transport, so the file content is never read as a JSON payload.
 */
export function createReportsExportService(transport: ApiTransport): ReportsExportService {
  async function exportReport(
    reportType: ReportExportType,
    filters?: ReportExportFilters,
  ): Promise<Blob> {
    return transport.requestBlob({
      path: EXPORT_PATHS[reportType],
      method: 'GET',
      query: toExportQueryParams(reportType, filters),
    })
  }

  return { exportReport }
}

// Eager singleton over the application's single transport (9uuf). Built at module
// evaluation, never as `{} as any`. `createReportsExportService` is the test
// seam.
export const reportsExportService = createReportsExportService(apiTransport)
