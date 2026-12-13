/**
 * Export report mutation hook.
 *
 * Wraps `reportsExportService.exportReport` in a TanStack Query mutation:
 * one synchronous CSV request, then a browser download triggered via a
 * temporary object URL. The backend export endpoints answer the file
 * directly — there is no asynchronous job to poll and no second fetch.
 *
 * Per the backend contract the server writes the export audit records; the
 * client cannot forge them and this hook writes none.
 */

import { useMutation } from '@tanstack/react-query'

import {
  type ReportExportFilters,
  type ReportExportType,
  reportsExportService,
} from '@/modules/reports/services/reports-export.service'

// ---------------------------------------------------------------------------
// Download trigger
// ---------------------------------------------------------------------------

/**
 * Creates a temporary Blob URL, triggers a browser download, then revokes
 * the URL.
 */
function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  // Revoke after a short delay to let the download start
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * Deterministic ASCII filename: `EIAMS-{reportType}-{yyyyMMdd-HHmm}.csv`
 * (local time of the export).
 */
export function buildExportFilename(reportType: ReportExportType, now: Date): string {
  const date =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}` +
    `-${pad2(now.getHours())}${pad2(now.getMinutes())}`
  return `EIAMS-${reportType}-${date}.csv`
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface UseExportReportOptions {
  /** Which report to export (maps to its `.../export` path) */
  reportType: ReportExportType
  /**
   * Filter/scope params forwarded to the export endpoint, using backend
   * parameter names (`fromUtc`/`toUtc`, `status`, …). These MUST match the
   * filters applied to the on-screen report. The server enforces scope —
   * the client cannot widen or bypass it.
   */
  filters?: ReportExportFilters
}

export interface UseExportReportResult {
  /**
   * Mutate to trigger an export.
   *
   * On success: browser download triggered automatically.
   * On error: error is set on the mutation; caller handles display.
   */
  exportReport: () => void
  isPending: boolean
  isError: boolean
  error: unknown
}

/**
 * Export report mutation (CSV only — the only format the server supports).
 *
 * Usage:
 * ```
 * const { exportReport, isPending } = useExportReport({
 *   reportType: 'count-adjustments',
 *   filters: { warehouseId, fromUtc: '2026-01-01T00:00:00.000Z' },
 * })
 * ```
 */
export function useExportReport(options: UseExportReportOptions) {
  const { reportType, filters } = options

  const mutation = useMutation({
    mutationFn: async () => {
      const blob = await reportsExportService.exportReport(reportType, filters)
      triggerDownload(blob, buildExportFilename(reportType, new Date()))
      return blob
    },
  })

  return {
    exportReport: () => mutation.mutate(),
    isPending: mutation.isPending,
    isError: mutation.isError,
    error: mutation.error,
  }
}
