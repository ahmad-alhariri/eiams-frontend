import { StatusBadge } from '@/shared/feedback/status-badge'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { cn } from '@/shared/utils/class-names'
import { formatDate } from '@/shared/utils/format'

import type { WarehouseInitializationStatus } from '@/modules/warehouse/types/warehouse.api-types'

/**
 * Read-only badge showing a warehouse's per-D-OPEN-02 initialization state
 * (PRD §6.2, §6.4, §6.10). Four wire strings — NotInitialized, Initialized,
 * ZeroStock, Reversed — each render an Arabic chip so the user can tell at a
 * glance whether the warehouse is ready for Opening.
 *
 * The Arabic labels and the colour family both come from the shared
 * `StatusBadge` registry under the `warehouse-initialization` entity. This
 * component owns no tone map of its own: `docs/design-tokens.md` forbids a
 * feature component from maintaining its own status-color switch statement,
 * and a private palette here is how the four literal Tailwind colours drifted
 * in. The cut-off date is module-specific presentation, so it stays here.
 *
 * Loading and failure are part of the state surface, not "no state": while the
 * initialization read is in flight (or failed) the badge must say so instead of
 * rendering nothing, because the form's save gate depends on that answer.
 */
export function WarehouseInitializationBadge({
  status,
  asOfDate,
  isLoading = false,
  isError = false,
  onRetry,
  className,
}: {
  status: WarehouseInitializationStatus | undefined | null
  asOfDate?: string | null | undefined
  isLoading?: boolean
  isError?: boolean
  onRetry?: () => void
  className?: string
}): React.ReactElement | null {
  // The status string is Arabic-labelled at the registry, so i18n is
  // intentionally not consulted here and the badge reads identically on every
  // surface. An absent status with no loading/error signal renders nothing
  // rather than guessing.
  if (isLoading) {
    return (
      <span
        data-slot="warehouse-initialization-badge"
        data-testid="warehouse-initialization-badge"
        data-state="loading"
        className={cn('inline-flex items-center gap-1 text-xs font-medium', className)}
        dir="rtl"
      >
        <Badge variant="outline">جارٍ التحقق من حالة التهيئة...</Badge>
      </span>
    )
  }
  if (isError) {
    return (
      <span
        data-slot="warehouse-initialization-badge"
        data-testid="warehouse-initialization-badge"
        data-state="error"
        role="alert"
        className={cn('inline-flex flex-wrap items-center gap-2 text-xs font-medium', className)}
        dir="rtl"
      >
        <Badge variant="destructive">تعذّر التحقق من حالة التهيئة.</Badge>
        {onRetry !== undefined ? (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            إعادة المحاولة
          </Button>
        ) : null}
      </span>
    )
  }
  if (status === undefined || status === null) {
    return null
  }
  return (
    <span
      data-slot="warehouse-initialization-badge"
      data-testid="warehouse-initialization-badge"
      data-status={status}
      className={cn('inline-flex items-center gap-1 text-xs font-medium', className)}
      dir="rtl"
    >
      <StatusBadge entity="warehouse-initialization" status={status} />
      {asOfDate !== undefined && asOfDate !== null ? (
        <span className="opacity-70">· {formatDate(asOfDate)}</span>
      ) : null}
    </span>
  )
}
