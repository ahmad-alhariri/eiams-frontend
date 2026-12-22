import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { useScopedMaterialSelector } from '@/shared/scopes/use-scoped-material-selector'
import {
  stockMovementDisplayLabelAr,
  stockMovementTypeLabelAr,
} from '@/modules/inventory/components/stock-movement-labels'
import { useStockMovementsQuery } from '@/modules/inventory/hooks/use-inventory-queries'
import type { ListStockMovementsQuery } from '@/modules/inventory/types/inventory.types'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { AsyncSelect } from '@/shared/ui/async-select'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { dataTableFeatures, type DataTableSortState } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { DatePicker } from '@/shared/ui/date-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { normalizeApiError } from '@/shared/services/api-error'
import {
  endOfLocalDayIso,
  localDateRangeError,
  startOfLocalDayIso,
} from '@/shared/utils/date-range'
import { pageRows } from '@/shared/utils/table-data'
import { formatDateTime, formatIdentifier, formatNumber, formatUuid } from '@/shared/utils/format'
import type { StockMovement } from '@/modules/inventory/types/inventory.types'
import type {
  MovementType,
  SortDirection,
  StockMovementSortField,
} from '@/modules/inventory/types/inventory.api-types'

// The ROW type is the handwritten wire contract the inventory service returns
// (`inventory.api-types`), NOT the frozen generated snapshot: `postedBy` is a
// UUID string on the wire (see `inventory-wire-fixtures.ts` for the backend
// DTO evidence), so a generated `postedBy: NamedReference` here is what made
// this table read a `.displayName` the API never sends. Sorting/label unions
// stay on the generated snapshot because they are UI-side presentation
// vocabularies, not wire payloads.
const movementColumnHelper = createColumnHelper<typeof dataTableFeatures, StockMovement>()

const MOVEMENT_SORT_FIELDS = [
  'PostedAt',
  'WarehouseDisplayName',
  'MaterialDisplayName',
  'MovementType',
  'QuantityDelta',
] as const satisfies readonly StockMovementSortField[]

const MOVEMENT_TYPE_OPTIONS: readonly MovementType[] = [
  'Receipt',
  'Issue',
  'TransferIn',
  'TransferOut',
  'AdjustmentIn',
  'AdjustmentOut',
  'Opening',
]

function isMovementSortField(value: string): value is StockMovementSortField {
  return (MOVEMENT_SORT_FIELDS as readonly string[]).includes(value)
}

function formatSignedDelta(quantityDelta: number): string {
  const formatted = formatNumber(quantityDelta, { maxFractionDigits: 3 })
  return quantityDelta > 0 ? `+${formatted}` : formatted
}

type FilterFieldProps = {
  children: ReactNode
  label: string
  /** Inline Arabic error shown under the control (the repo's field-error style). */
  error?: { id: string; messageAr: string } | undefined
}

function FilterField({ children, label, error }: FilterFieldProps) {
  return (
    <div className="flex min-w-44 flex-col gap-2 text-sm font-medium text-foreground">
      <span>{label}</span>
      {children}
      {error ? (
        <p id={error.id} role="alert" className="text-sm font-medium text-destructive">
          {error.messageAr}
        </p>
      ) : null}
    </div>
  )
}

/**
 * Immutable, server-paginated stock ledger. All filtering, ordering, scope,
 * and row construction are delegated to the inventory read contract.
 */
function StockMovementsPage() {
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [warehouseId, setWarehouseId] = useState<string | undefined>()
  const [materialId, setMaterialId] = useState<string | undefined>()
  const [movementType, setMovementType] = useState<MovementType | undefined>()
  const [postedFrom, setPostedFrom] = useState<Date | undefined>()
  const [postedTo, setPostedTo] = useState<Date | undefined>()
  const [pickerResetKey, setPickerResetKey] = useState(0)
  const [sortBy, setSortBy] = useState<StockMovementSortField>('PostedAt')
  const [sortDirection, setSortDirection] = useState<SortDirection>('Descending')
  const warehouseSelector = useScopedWarehouseSelector()
  const materialSelector = useScopedMaterialSelector(true)
  const rangeErrorId = useId()

  /**
   * The server refuses a range that is half filled, inverted or longer than
   * 366 days (`DateRangeLimits.IsValid`, also enforced by the stock-movements
   * query validator) with a 400 the list cannot explain, so the pair is
   * checked here first — with the same shared rule and Arabic wording as the
   * audit explorer — and a broken range is never sent.
   */
  const rangeError = useMemo(
    () =>
      localDateRangeError(
        { from: postedFrom, to: postedTo },
        { fromLabelAr: 'من تاريخ الترحيل', toLabelAr: 'إلى تاريخ الترحيل' },
      ),
    [postedFrom, postedTo],
  )
  const dateFrom = startOfLocalDayIso(postedFrom)
  const dateTo = endOfLocalDayIso(postedTo)

  const query = useMemo<ListStockMovementsQuery>(
    () => ({
      // D-INV-READ-01 keeps `page` one-based, the same value the DataTable control holds. A
      // zero-based `pageIndex` would not bind to the wire parameter at all, leaving the server on
      // its default page for every request.
      page: currentPage,
      pageSize,
      sortBy,
      sortDirection,
      ...(warehouseId === undefined ? {} : { warehouseId }),
      ...(materialId === undefined ? {} : { materialId }),
      ...(movementType === undefined ? {} : { movementType }),
      ...(rangeError !== null || dateFrom === undefined ? {} : { fromUtc: dateFrom }),
      ...(rangeError !== null || dateTo === undefined ? {} : { toUtc: dateTo }),
    }),
    [
      currentPage,
      dateFrom,
      dateTo,
      materialId,
      movementType,
      pageSize,
      rangeError,
      sortBy,
      sortDirection,
      warehouseId,
    ],
  )
  const movementsQuery = useStockMovementsQuery(query)

  const resetPage = useCallback(() => setPage(1), [setPage])

  const handleSortChange = useCallback(
    (next: DataTableSortState | null) => {
      if (next === null || !isMovementSortField(next.id)) {
        return
      }
      setSortBy(next.id)
      setSortDirection(next.direction === 'asc' ? 'Ascending' : 'Descending')
      resetPage()
    },
    [resetPage],
  )

  const handleWarehouseChange = useCallback(
    (value: string | null) => {
      setWarehouseId(value ?? undefined)
      resetPage()
    },
    [resetPage],
  )

  const handleMaterialChange = useCallback(
    (value: string | null) => {
      setMaterialId(value ?? undefined)
      resetPage()
    },
    [resetPage],
  )

  const handleMovementTypeChange = useCallback(
    (value: string | null) => {
      setMovementType(
        value !== null && MOVEMENT_TYPE_OPTIONS.includes(value as MovementType)
          ? (value as MovementType)
          : undefined,
      )
      resetPage()
    },
    [resetPage],
  )

  const handleDateFromChange = useCallback(
    (date: Date | undefined) => {
      setPostedFrom(date)
      resetPage()
    },
    [resetPage],
  )

  const handleDateToChange = useCallback(
    (date: Date | undefined) => {
      setPostedTo(date)
      resetPage()
    },
    [resetPage],
  )

  const clearFilters = useCallback(() => {
    setWarehouseId(undefined)
    setMaterialId(undefined)
    setMovementType(undefined)
    setPostedFrom(undefined)
    setPostedTo(undefined)
    setPickerResetKey((key) => key + 1)
    resetPage()
  }, [resetPage])

  const columns = useMemo(
    () =>
      movementColumnHelper.columns([
        movementColumnHelper.accessor('postedAtUtc', {
          id: 'PostedAt',
          header: 'تاريخ الترحيل',
          cell: ({ getValue, row }) => (
            <Link
              to={ROUTE_PATHS.inventoryMovementDetail.replace(':movementId', row.original.id)}
              aria-label={`عرض تفاصيل حركة ${formatUuid(row.original.id)}`}
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <span dir="rtl">{formatDateTime(getValue())}</span>
            </Link>
          ),
        }),
        movementColumnHelper.accessor((movement) => movement.warehouseName, {
          id: 'WarehouseDisplayName',
          header: 'المستودع',
        }),
        movementColumnHelper.accessor((movement) => movement.materialNameAr, {
          id: 'MaterialDisplayName',
          header: 'المادة',
        }),
        movementColumnHelper.accessor('movementType', {
          id: 'MovementType',
          header: 'نوع الحركة',
          // Row label qualifies an opposite-sign adjustment's actual balance
          // effect; the filter below keeps the literal type label/API value.
          cell: ({ row }) => (
            <Badge variant="outline">{stockMovementDisplayLabelAr(row.original)}</Badge>
          ),
        }),
        movementColumnHelper.accessor('quantityDelta', {
          id: 'QuantityDelta',
          header: 'التغير في الرصيد',
          cell: ({ getValue }) => (
            <span
              dir="ltr"
              className={
                getValue() < 0 ? 'font-semibold text-destructive' : 'font-semibold text-success'
              }
            >
              {formatSignedDelta(getValue())}
            </span>
          ),
        }),
        movementColumnHelper.accessor('documentReferenceNumber', {
          id: 'documentReference',
          header: 'مرجع المستند',
          enableSorting: false,
          cell: ({ getValue }) => {
            const documentReference = getValue()
            return (
              <span dir="ltr">{documentReference ? formatIdentifier(documentReference) : '—'}</span>
            )
          },
        }),
        movementColumnHelper.accessor('postedBy', {
          id: 'postedBy',
          header: 'رُحّلت بواسطة',
          enableSorting: false,
          // `postedBy` is the posting user's UUID string. There is no display
          // name on the movement projection to resolve, so the cell shows the
          // same raw identifier the detail page renders rather than a field
          // the API never sends.
          cell: ({ getValue }) => (
            <span dir="ltr" className="break-all">
              {getValue()}
            </span>
          ),
        }),
      ]),
    [],
  )

  const tableSortState: DataTableSortState = {
    id: sortBy,
    direction: sortDirection === 'Ascending' ? 'asc' : 'desc',
  }
  const page = movementsQuery.data
  // The shared normalizer already selected the table's Arabic by wire code;
  // rendering its `titleAr` is what stops a 401 from wearing a connection
  // message when only `detailAr` is null.
  const movementsError = movementsQuery.isError ? normalizeApiError(movementsQuery.error) : null

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="حركات المخزون"
        subtitle="سجل حركات غير قابل للتعديل؛ يعرض الخادم الحركات ضمن نطاق العمل ويملك التصفية والترتيب والترقيم."
        toolbar={
          <div className="grid w-full gap-3 md:grid-cols-2 xl:grid-cols-3">
            <FilterField label="المستودع">
              <AsyncSelect
                value={warehouseId ?? null}
                onValueChange={(value) => handleWarehouseChange(value)}
                loadOptions={warehouseSelector.loadOptions}
                disabled={!warehouseSelector.scopeReady}
                placeholder="ابحث عن مستودع..."
                inputProps={{ 'aria-label': 'تصفية حسب المستودع' }}
              />
            </FilterField>
            <FilterField label="المادة">
              <AsyncSelect
                value={materialId ?? null}
                onValueChange={(value) => handleMaterialChange(value)}
                loadOptions={materialSelector.loadOptions}
                minQueryLength={0}
                disabled={!materialSelector.scopeReady}
                placeholder="ابحث عن مادة..."
                inputProps={{ 'aria-label': 'تصفية حسب المادة' }}
              />
            </FilterField>
            <FilterField label="نوع الحركة">
              <Select value={movementType ?? 'all'} onValueChange={handleMovementTypeChange}>
                <SelectTrigger aria-label="تصفية حسب نوع الحركة">
                  <SelectValue>
                    {movementType === undefined
                      ? 'كل الحركات'
                      : stockMovementTypeLabelAr(movementType)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل الحركات</SelectItem>
                  {MOVEMENT_TYPE_OPTIONS.map((type) => (
                    <SelectItem key={type} value={type}>
                      {stockMovementTypeLabelAr(type)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FilterField>
            <FilterField
              label="من تاريخ الترحيل"
              error={
                rangeError?.field === 'from'
                  ? { id: rangeErrorId, messageAr: rangeError.messageAr }
                  : undefined
              }
            >
              <DatePicker
                key={`posted-from-${pickerResetKey}`}
                ariaLabel="من تاريخ الترحيل"
                {...(rangeError?.field === 'from'
                  ? { 'aria-invalid': true, 'aria-describedby': rangeErrorId }
                  : {})}
                onChange={handleDateFromChange}
              />
            </FilterField>
            <FilterField
              label="إلى تاريخ الترحيل"
              error={
                rangeError?.field === 'to'
                  ? { id: rangeErrorId, messageAr: rangeError.messageAr }
                  : undefined
              }
            >
              <DatePicker
                key={`posted-to-${pickerResetKey}`}
                ariaLabel="إلى تاريخ الترحيل"
                {...(rangeError?.field === 'to'
                  ? { 'aria-invalid': true, 'aria-describedby': rangeErrorId }
                  : {})}
                onChange={handleDateToChange}
              />
            </FilterField>
            <div className="flex items-end">
              <Button type="button" variant="outline" onClick={clearFilters}>
                مسح عوامل التصفية
              </Button>
            </div>
          </div>
        }
      />

      <ContentCard
        title="سجل الحركات"
        description="كل صف يمثل حركة مخزون ثابتة أنشأها الخادم من مستند مُرحّل؛ لا يمكن تعديل السجل من هذه الشاشة."
      >
        <DataTableServer
          columns={columns}
          data={pageRows(page, movementsQuery.isError) as StockMovement[] | null | undefined}
          isLoading={movementsQuery.isLoading}
          isFetching={movementsQuery.isFetching}
          isError={movementsQuery.isError}
          onRetry={() => void movementsQuery.refetch()}
          errorTitle="تعذّر تحميل حركات المخزون"
          errorMessage={
            movementsError === null
              ? 'تعذّر جلب سجل الحركات من الخادم. تحقق من الاتصال ثم أعد المحاولة.'
              : (movementsError.detailAr ?? movementsError.titleAr)
          }
          emptyTitle="لا توجد حركات مخزون"
          emptyDescription="لم يتم العثور على حركات تطابق عوامل التصفية الحالية ضمن نطاق العمل."
          page={currentPage}
          pageSize={pageSize}
          totalCount={page?.meta.totalItems}
          totalPages={Math.max(page?.meta.totalPages ?? 1, 1)}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          sort={{ sortState: tableSortState, onSortChange: handleSortChange }}
        />
      </ContentCard>
    </div>
  )
}

export default StockMovementsPage
