/**
 * Export button.
 *
 * Renders a CSV export action for a report table. The backend serves five
 * synchronous CSV export endpoints (see `reports-export.service.ts`); CSV is
 * the only supported format, so no other format is offered.
 *
 * The button is permission-gated by `requiredPermission`: without it nothing
 * renders. When clicked it forwards the caller's `filters` — the same filters
 * the on-screen table is showing, under backend parameter names — to the
 * export endpoint and downloads the returned CSV. A failed export is shown
 * inline, in Arabic, next to the button.
 */

import { IconDownload } from '@tabler/icons-react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { useExportReport } from '@/modules/reports/hooks/use-export-report'
import type {
  ReportExportFilters,
  ReportExportType,
} from '@/modules/reports/services/reports-export.service'
import type { PermissionCode } from '@/config/permissions'
import { Button } from '@/shared/ui/button'
import { normalizeApiError } from '@/shared/services/api-error'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ExportButtonProps {
  /** The report type for the export service */
  reportType: ReportExportType
  /** Permission code required to export this report */
  requiredPermission: PermissionCode
  /**
   * Filters forwarded to the export endpoint, using backend parameter names.
   * MUST match the filters applied to the on-screen report.
   */
  filters?: ReportExportFilters
  /** Button label; defaults to Arabic */
  label?: string
  /** Additional CSS classes for the button */
  className?: string
}

const DEFAULT_LABEL = 'تصدير CSV'
const PENDING_LABEL = 'جارٍ التصدير...'

export function ExportButton({
  reportType,
  requiredPermission,
  filters,
  label,
  className,
}: ExportButtonProps) {
  const { has } = usePermission()
  const { exportReport, isPending, isError, error } = useExportReport({
    reportType,
    ...(filters === undefined ? {} : { filters }),
  })

  if (!has(requiredPermission)) {
    return null
  }

  return (
    <span className="inline-flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        disabled={isPending}
        onClick={() => exportReport()}
        className={className}
      >
        <IconDownload aria-hidden />
        {isPending ? PENDING_LABEL : (label ?? DEFAULT_LABEL)}
      </Button>
      {isError ? (
        <span role="alert" className="text-sm text-destructive">
          {normalizeApiError(error).titleAr}
        </span>
      ) : null}
    </span>
  )
}
