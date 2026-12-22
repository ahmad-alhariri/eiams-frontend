import { createColumnHelper } from '@tanstack/react-table'
import { useMemo } from 'react'
import { Link } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { useAuditLogsQuery } from '@/modules/audit/hooks/use-audit-queries'
import {
  getAuditActionDisplay,
  toAuditRowAccessibleName,
} from '@/modules/audit/types/audit-display'
import { InventoryLowStockBadge } from '@/modules/inventory/components/inventory-low-stock-badge'
import { useInventoryBalancesQuery } from '@/modules/inventory/hooks/use-inventory-queries'
import type { InventoryBalance } from '@/modules/inventory/types/inventory.api-types'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { pageRows } from '@/shared/utils/table-data'
import { formatDateTime, formatNumber, formatUuid } from '@/shared/utils/format'
import type { AuditLogHeader } from '@/modules/audit/types/audit.api-types'

const auditColumnHelper = createColumnHelper<typeof dataTableFeatures, AuditLogHeader>()
const balanceColumnHelper = createColumnHelper<typeof dataTableFeatures, InventoryBalance>()

/**
 * Recent activity & operational alerts (e23-t04).
 *
 * Per D-RPT-01 §"Recent activity and low-stock attention" the panel composes
 * two separately-permissioned server projections:
 *
 *  - "نشاط حديث" — the immutable audit header list
 *    (existing `D-AUD-02` operation), guarded by `audit-logs:view`.
 *  - "تنبيهات تشغيلية" — the inventory balance list with the low-stock
 *    server projection inline (existing `D-INV-READ-01` operation), guarded
 *    by `inventory:view`.
 *
 * The panel never constructs a new alert score, derives lifecycle history,
 * or claims a new aggregate. Sections whose permission the caller lacks are
 * hidden — not rendered as a synthetic empty.
 */
function RecentActivityPanelImpl() {
  const { has } = usePermission()
  const canViewAudit = has('audit.view')
  const canViewInventory = has('inventory.view')

  return (
    <div className="flex flex-col gap-6">
      {canViewAudit ? <RecentAuditSection /> : null}
      {canViewInventory ? <OperationalAlertsSection /> : null}
      {!canViewAudit && !canViewInventory ? (
        <p className="rounded-md border border-border bg-muted p-4 text-sm text-muted-foreground">
          لا تتوفر لديك صلاحية لعرض نشاط حديث أو تنبيهات تشغيلية.
        </p>
      ) : null}
    </div>
  )
}

/**
 * Most recent audit headers — first page of the immutable, redacted server
 * audit projection. No client-side filtering, sorting, or pagination.
 */
function RecentAuditSection() {
  const pagination = useRecentSectionPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination

  const queryInput = useMemo(
    () => ({
      // The wire page is ONE-based (`PaginationQueryParameters.Page`), and the
      // audit list binds `page` — `pageIndex` is not a parameter the server
      // reads, so it silently kept every list on its first page.
      page: currentPage,
      pageSize,
    }),
    [currentPage, pageSize],
  )

  const auditQuery = useAuditLogsQuery(queryInput)
  const page = auditQuery.data

  const columns = useMemo(
    () =>
      auditColumnHelper.columns([
        auditColumnHelper.accessor('createdAtUtc', {
          id: 'CreatedAtUtc',
          header: 'تاريخ الإنشاء',
          cell: ({ getValue }) => formatDateTime(getValue()),
        }),
        auditColumnHelper.accessor('action', {
          id: 'Action',
          header: 'الإجراء',
          // Same label path as the audit explorer: the server's Arabic label
          // wins, and the module's table is only the fallback when the server
          // sent none (or echoed the raw code).
          cell: ({ getValue, row }) => {
            const display = getAuditActionDisplay(getValue(), row.original.actionDisplayAr)
            return display.isKnown ? (
              <span>{display.text}</span>
            ) : (
              <code dir="ltr" className="text-xs font-medium text-muted-foreground">
                {display.text}
              </code>
            )
          },
        }),
        auditColumnHelper.accessor('entityId', {
          id: 'EntityId',
          header: 'السجل المتأثر',
          cell: ({ getValue, row }) => (
            <Link
              to={`${ROUTE_PATHS.audit}?auditLogId=${encodeURIComponent(row.original.id)}`}
              aria-label={toAuditRowAccessibleName(row.original)}
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <span dir="ltr">{formatUuid(getValue())}</span>
            </Link>
          ),
        }),
        auditColumnHelper.accessor('userId', {
          id: 'UserId',
          header: 'بواسطة',
          // The live detail carries the actor's IDENTIFIER only — there is no
          // user directory on the backend, so no display name exists to show.
          cell: ({ getValue }) => {
            const userId = getValue()
            return userId === null ? <span>—</span> : <span dir="ltr">{formatUuid(userId)}</span>
          },
        }),
      ]),
    [],
  )

  return (
    <section aria-labelledby="recent-audit-heading" className="flex flex-col gap-3">
      <h3 id="recent-audit-heading" className="text-lg font-semibold text-foreground">
        نشاط حديث
      </h3>
      <DataTableServer
        columns={columns}
        data={pageRows(page, auditQuery.isError)}
        isLoading={auditQuery.isLoading}
        isFetching={auditQuery.isFetching}
        isError={auditQuery.isError}
        onRetry={() => void auditQuery.refetch()}
        errorTitle="تعذّر تحميل سجل التدقيق"
        errorMessage="تعذّر جلب عمليات التدقيق من الخادم. تحقق من الاتصال ثم أعد المحاولة."
        emptyTitle="لا توجد عمليات تدقيق"
        emptyDescription="لم يتم تسجيل أي عمليات تدقيق في النطاق الحالي."
        page={currentPage}
        pageSize={pageSize}
        totalCount={page?.totalItems}
        totalPages={Math.max(page?.totalPages ?? 1, 1)}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
    </section>
  )
}

/**
 * Low-stock aware inventory projection — the existing balance list rendered
 * with the server-side `InventoryLowStockBadge` inline. The panel deliberately
 * does not filter to "low only" (that would require a client filter not
 * present in `ListInventoryBalancesQuery`); it shows the full list and lets
 * the badge surface the threshold-constrained rows.
 */
function OperationalAlertsSection() {
  const pagination = useRecentSectionPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination

  const queryInput = useMemo(
    () => ({
      page: currentPage,
      pageSize,
    }),
    [currentPage, pageSize],
  )

  const balancesQuery = useInventoryBalancesQuery(queryInput)
  const page = balancesQuery.data

  const columns = useMemo(
    () =>
      balanceColumnHelper.columns([
        balanceColumnHelper.accessor((balance) => balance.warehouseName, {
          id: 'Warehouse',
          header: 'المستودع',
        }),
        balanceColumnHelper.accessor((balance) => balance.materialNameAr, {
          id: 'Material',
          header: 'المادة',
        }),
        balanceColumnHelper.accessor('quantity', {
          id: 'Quantity',
          header: 'الرصيد',
          cell: ({ getValue }) => (
            <span className="font-semibold text-foreground">
              {formatNumber(getValue(), { maxFractionDigits: 3 })}
            </span>
          ),
        }),
        balanceColumnHelper.accessor('lowStock', {
          id: 'LowStock',
          header: 'حالة التنبيه',
          cell: ({ getValue }) => (
            <InventoryLowStockBadge
              state={getValue().state}
              thresholdQuantity={getValue().thresholdQuantity}
            />
          ),
        }),
      ]),
    [],
  )

  return (
    <section aria-labelledby="operational-alerts-heading" className="flex flex-col gap-3">
      <h3 id="operational-alerts-heading" className="text-lg font-semibold text-foreground">
        تنبيهات تشغيلية
      </h3>
      <DataTableServer
        columns={columns}
        data={pageRows(page, balancesQuery.isError)}
        isLoading={balancesQuery.isLoading}
        isFetching={balancesQuery.isFetching}
        isError={balancesQuery.isError}
        onRetry={() => void balancesQuery.refetch()}
        errorTitle="تعذّر تحميل تنبيهات المخزون"
        errorMessage="تعذّر جلب قائمة الأرصدة. حاول مرة أخرى."
        emptyTitle="لا توجد أرصدة"
        emptyDescription="لم يتم العثور على أرصدة في النطاق الحالي."
        page={currentPage}
        pageSize={pageSize}
        totalCount={page?.meta.totalItems}
        totalPages={Math.max(page?.meta.totalPages ?? 1, 1)}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
    </section>
  )
}

/** Small wrapper so both sub-sections share one pagination config. */
function useRecentSectionPagination() {
  return useServerPagination({ initialPage: 1, initialPageSize: 10 })
}

export function RecentActivityPanel() {
  return <RecentActivityPanelImpl />
}
