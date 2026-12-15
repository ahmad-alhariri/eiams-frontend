import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconDownload, IconRefresh, IconWand } from '@tabler/icons-react'
import { Link } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import {
  useInventoryBalanceRepairMutation,
  useInventoryMismatchesQuery,
} from '@/modules/inventory/hooks/use-inventory-reconciliation'
import type {
  InventoryBalanceMismatch,
  InventoryBalanceRepairItem,
} from '@/modules/inventory/types/inventory-reconciliation.types'
import { useScopedMaterialSelector } from '@/shared/scopes/use-scoped-material-selector'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { AsyncSelect } from '@/shared/ui/async-select'
import { Button } from '@/shared/ui/button'
import { normalizeApiError } from '@/shared/services/api-error'
import { formatDateTime, formatNumber } from '@/shared/utils/format'

const PAGE_SIZE = 25
const REPAIR_LIMIT = 200
const EMPTY_ROWS: ReadonlyArray<InventoryBalanceMismatch> = []

function mismatchLabel(kind: InventoryBalanceMismatch['kind']): string {
  switch (kind) {
    case 'Drifted':
      return 'اختلاف في الرصيد المحفوظ'
    case 'MissingCacheRow':
      return 'صف الرصيد غير موجود'
    case 'OrphanCacheRow':
      return 'رصيد محفوظ بلا حركة'
    case 'NegativeLedgerSum':
      return 'مجموع الحركات سالب — غير قابل للإصلاح'
  }
}

function repairItem(row: InventoryBalanceMismatch): InventoryBalanceRepairItem {
  return {
    warehouseId: row.warehouseId,
    materialId: row.materialId,
    kind: row.kind,
    expectedCachedQuantity: row.cachedQuantity,
    expectedRowVersion: row.balanceRowVersion,
    expectedLedgerQuantity: row.ledgerQuantity,
  }
}

function InventoryBalanceReconciliationPage() {
  const activeScope = useActiveScopeContext().activeScopeCacheKey
  const scopeKey =
    activeScope === undefined
      ? 'scope-unavailable'
      : `${activeScope.kind}:${'id' in activeScope ? activeScope.id : ''}`

  return <InventoryBalanceReconciliationContent key={scopeKey} />
}

function InventoryBalanceReconciliationContent() {
  const { has, hasAll } = usePermission()
  const canRepair = hasAll(['inventory.balance.verify', 'inventory.balance.repair'])
  const warehouseSelector = useScopedWarehouseSelector()
  const materialSelector = useScopedMaterialSelector(true)
  const [warehouseId, setWarehouseId] = useState<string | undefined>()
  const [materialId, setMaterialId] = useState<string | undefined>()
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<ReadonlyArray<InventoryBalanceMismatch>>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const repairLock = useRef(false)
  const repairDialog = useRef<HTMLDialogElement>(null)
  const query = useInventoryMismatchesQuery({
    page,
    pageSize: PAGE_SIZE,
    ...(warehouseId === undefined ? {} : { warehouseId }),
    ...(materialId === undefined ? {} : { materialId }),
  })
  const repairMutation = useInventoryBalanceRepairMutation()
  const rows = query.data?.items ?? EMPTY_ROWS
  const normalizedError = query.isError ? normalizeApiError(query.error) : null
  const isStaleError =
    repairMutation.isError &&
    normalizeApiError(repairMutation.error).code === 'INVENTORY_BALANCES_REPAIR_STALE_PREVIEW'
  const selectedWarehouse = selected[0]?.warehouseId
  const eligibleRows = useMemo(() => rows.filter((row) => row.kind !== 'NegativeLedgerSum'), [rows])
  const allCurrentSelected = useMemo(
    () =>
      eligibleRows.length > 0 &&
      eligibleRows.every((row) =>
        selected.some(
          (item) => item.warehouseId === row.warehouseId && item.materialId === row.materialId,
        ),
      ),
    [eligibleRows, selected],
  )

  const resetScope = useCallback((nextWarehouse?: string, nextMaterial?: string) => {
    setSelected([])
    setNotice(null)
    setWarehouseId(nextWarehouse)
    setMaterialId(nextMaterial)
    setPage(1)
  }, [])

  const refresh = async () => {
    setSelected([])
    setNotice(null)
    await query.refetch()
  }

  const toggleRow = (row: InventoryBalanceMismatch, checked: boolean) => {
    if (!canRepair || row.kind === 'NegativeLedgerSum') return
    setSelected((current) => {
      if (!checked)
        return current.filter(
          (item) => item.warehouseId !== row.warehouseId || item.materialId !== row.materialId,
        )
      if (
        current.length >= REPAIR_LIMIT ||
        (selectedWarehouse && selectedWarehouse !== row.warehouseId)
      ) {
        return current
      }
      return [...current, row]
    })
    setNotice(null)
  }

  const togglePage = (checked: boolean) => {
    if (!checked) {
      setSelected([])
      return
    }
    const selectedWh = selectedWarehouse ?? eligibleRows[0]?.warehouseId
    if (!selectedWh) return
    setSelected(eligibleRows.filter((row) => row.warehouseId === selectedWh).slice(0, REPAIR_LIMIT))
  }

  const exportCsv = async () => {
    try {
      const blob = await (
        await import('@/modules/inventory/services/inventory-reconciliation.service')
      ).inventoryReconciliationService.exportCsv({
        ...(warehouseId === undefined ? {} : { warehouseId }),
        ...(materialId === undefined ? {} : { materialId }),
      })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'مطابقة-أرصدة-المخزون.csv'
      anchor.click()
      URL.revokeObjectURL(url)
      setNotice('تم تنزيل ملف المطابقة للمرشحات الحالية.')
    } catch {
      setNotice('تعذّر تنزيل الملف. تحقّق من صلاحية المطابقة ثم أعد المحاولة.')
    }
  }

  const submitRepair = async () => {
    const trimmedReason = reason.trim()
    if (
      !canRepair ||
      selected.length < 1 ||
      selected.length > REPAIR_LIMIT ||
      trimmedReason.length < 1 ||
      trimmedReason.length > 500 ||
      selected.some((row) => row.kind === 'NegativeLedgerSum') ||
      new Set(selected.map((row) => row.warehouseId)).size !== 1
    )
      return
    if (repairLock.current) return
    repairLock.current = true
    try {
      await repairMutation.mutateAsync({ items: selected.map(repairItem), reason: trimmedReason })
      setSelected([])
      setReason('')
      setDialogOpen(false)
      setNotice('اكتمل إصلاح الأرصدة المحددة من سجل الحركات.')
      await query.refetch()
    } catch (error) {
      if (normalizeApiError(error).code === 'INVENTORY_BALANCES_REPAIR_STALE_PREVIEW') {
        setSelected([])
        setDialogOpen(false)
        setNotice(
          'أصبحت المعاينة قديمة بسبب تغيّر البيانات. حدّث النتائج ثم أعد اختيار الصفوف قبل أي محاولة جديدة.',
        )
        await query.refetch()
      } else {
        setNotice(
          'تعذّر تنفيذ الإصلاح. راجع صلاحياتك والسبب ثم أعد المحاولة عند التأكد من المعاينة.',
        )
      }
    } finally {
      repairLock.current = false
    }
  }

  const pageCount = Math.max(query.data?.totalPages ?? 1, 1)
  const hasSelectionPermissions =
    has('inventory.balance.verify') && canRepair && warehouseId !== undefined
  useEffect(() => {
    const element = repairDialog.current
    if (dialogOpen && element && !element.open) element.showModal()
    return () => {
      if (element?.open) element.close()
    }
  }, [dialogOpen])

  return (
    <main dir="rtl" className="min-w-0 space-y-5">
      <PageHeader
        title="مطابقة أرصدة المخزون"
        subtitle="قارن الرصيد المحفوظ بمجموع سجل الحركات. الإصلاح يحدّث صفوف الأرصدة المحددة فقط ولا يغيّر الحركات."
        toolbar={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void exportCsv()}
              disabled={!has('inventory.balance.verify')}
            >
              <IconDownload aria-hidden /> تنزيل CSV
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => void refresh()}
              disabled={query.isFetching}
            >
              <IconRefresh aria-hidden /> تحديث النتائج
            </Button>
          </div>
        }
      />
      <ContentCard
        title="نطاق المطابقة"
        description="تُرسل المرشحات والترقيم إلى الخادم، ويشمل ملف CSV المرشحات نفسها."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
            المستودع
            <AsyncSelect
              value={warehouseId ?? null}
              onValueChange={(value) => resetScope(value ?? undefined, materialId)}
              loadOptions={warehouseSelector.loadOptions}
              disabled={!warehouseSelector.scopeReady}
              placeholder="كل المستودعات ضمن الصلاحية"
              inputProps={{ 'aria-label': 'تصفية حسب المستودع' }}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
            المادة
            <AsyncSelect
              value={materialId ?? null}
              onValueChange={(value) => resetScope(warehouseId, value ?? undefined)}
              loadOptions={materialSelector.loadOptions}
              minQueryLength={0}
              disabled={!materialSelector.scopeReady}
              placeholder="كل المواد"
              inputProps={{ 'aria-label': 'تصفية حسب المادة' }}
            />
          </label>
        </div>
      </ContentCard>
      <ContentCard
        title="نتائج المقارنة"
        description="القيم المعروضة كما أعادها الخادم؛ الصفوف ذات مجموع الحركات السالب للعرض فقط."
      >
        {query.data ? (
          <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              ['مفاتيح تمت مقارنتها', query.data.summary.totalKeysCompared],
              ['متطابقة', query.data.summary.matchedCount],
              ['اختلافات', query.data.summary.mismatchCount],
              ['مجموع حركات سالب', query.data.summary.negativeLedgerSumCount],
              ['صفوف صفرية بلا حركات', query.data.summary.orphanZeroCount],
            ].map(([label, count]) => (
              <div key={label} className="rounded-md bg-muted/50 p-3">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-lg font-semibold" dir="ltr">
                  {formatNumber(Number(count))}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {notice ? (
          <p role="status" className="mb-3 rounded-md bg-info/10 p-3 text-sm">
            {notice}
          </p>
        ) : null}
        {isStaleError ? (
          <p role="alert" className="mb-3 rounded-md bg-warning/10 p-3 text-sm">
            المعاينة قديمة. حدّث النتائج وأعد اختيار العناصر؛ لن يعاد إرسال الإصلاح تلقائياً.
          </p>
        ) : null}
        {query.isError ? (
          <div role="alert" className="mb-4 rounded-md bg-destructive/10 p-3 text-sm">
            <p>
              {normalizedError?.detailAr ??
                normalizedError?.titleAr ??
                'تعذّر تحميل نتائج المطابقة.'}
            </p>
            <Button type="button" variant="outline" className="mt-2" onClick={() => void refresh()}>
              إعادة تحميل النتائج
            </Button>
          </div>
        ) : null}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {hasSelectionPermissions ? (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={allCurrentSelected}
                  disabled={eligibleRows.length === 0}
                  onChange={(event) => togglePage(event.target.checked)}
                  aria-label="تحديد عناصر الصفحة القابلة للإصلاح"
                />
                تحديد عناصر الصفحة القابلة للإصلاح
              </label>
              <span className="text-sm text-muted-foreground">
                المحدد: {formatNumber(selected.length)} من {formatNumber(REPAIR_LIMIT)}
              </span>
              <Button
                type="button"
                disabled={
                  selected.length === 0 ||
                  selected.length > REPAIR_LIMIT ||
                  repairMutation.isPending
                }
                onClick={() => setDialogOpen(true)}
              >
                <IconWand aria-hidden /> مراجعة الإصلاح
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {canRepair
                ? 'اختر مستودعاً محدداً لعرض خيارات الإصلاح؛ لا يمكن إصلاح النتائج غير المقيدة بمستودع.'
                : 'العرض والتصدير متاحان بصلاحية المطابقة؛ الإصلاح يتطلب صلاحيتي المطابقة والإصلاح ضمن المستودع نفسه.'}
            </p>
          )}
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {query.isFetching
              ? 'جارٍ تحديث النتائج…'
              : `النتائج: ${formatNumber(query.data?.totalItems ?? 0)}`}
          </p>
        </div>
        <div className="min-w-0 overflow-x-auto rounded-md border">
          <table className="w-full min-w-[56rem] max-sm:min-w-[40rem] text-sm">
            <thead className="bg-muted/50 text-start">
              <tr>
                {hasSelectionPermissions ? (
                  <th className="p-3" scope="col">
                    اختيار
                  </th>
                ) : null}
                <th className="p-3" scope="col">
                  المستودع
                </th>
                <th className="p-3" scope="col">
                  المادة
                </th>
                <th className="p-3" scope="col">
                  الحالة
                </th>
                <th className="p-3 text-end" scope="col">
                  الرصيد المحفوظ
                </th>
                <th className="p-3 text-end" scope="col">
                  مجموع الحركات
                </th>
                <th className="p-3 text-end" scope="col">
                  الفرق
                </th>
                <th className="p-3 text-end" scope="col">
                  عدد الحركات
                </th>
                <th className="p-3" scope="col">
                  آخر حركة
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const checked = selected.some(
                  (item) =>
                    item.warehouseId === row.warehouseId && item.materialId === row.materialId,
                )
                const disabled =
                  row.kind === 'NegativeLedgerSum' ||
                  (selectedWarehouse !== undefined && selectedWarehouse !== row.warehouseId) ||
                  (selected.length >= REPAIR_LIMIT && !checked)
                return (
                  <tr key={`${row.warehouseId}:${row.materialId}`} className="border-t">
                    {hasSelectionPermissions ? (
                      <td className="p-3">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={(event) => toggleRow(row, event.target.checked)}
                          aria-label={`اختيار ${row.materialNameAr} في ${row.warehouseName}`}
                        />
                      </td>
                    ) : null}
                    <td className="p-3">
                      {row.warehouseName}{' '}
                      <span dir="ltr" className="text-muted-foreground">
                        ({row.warehouseCode})
                      </span>
                    </td>
                    <td className="p-3">
                      <span className="font-medium">{row.materialNameAr}</span>
                      <span dir="ltr" className="ms-2 text-muted-foreground">
                        {row.materialCode}
                      </span>
                    </td>
                    <td className="p-3">{mismatchLabel(row.kind)}</td>
                    <td className="p-3 text-end" dir="ltr">
                      {row.cachedQuantity === null ? '—' : formatNumber(row.cachedQuantity)}
                    </td>
                    <td className="p-3 text-end" dir="ltr">
                      {formatNumber(row.ledgerQuantity)}
                    </td>
                    <td className="p-3 text-end" dir="ltr">
                      {formatNumber(row.difference)}
                    </td>
                    <td className="p-3 text-end" dir="ltr">
                      {formatNumber(row.movementCount)}
                    </td>
                    <td className="p-3">
                      {row.lastMovementPostedAtUtc
                        ? formatDateTime(row.lastMovementPostedAtUtc)
                        : '—'}
                    </td>
                  </tr>
                )
              })}
              {!query.isFetching && rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={hasSelectionPermissions ? 9 : 8}
                    className="p-8 text-center text-muted-foreground"
                  >
                    لا توجد اختلافات تطابق نطاق البحث الحالي.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <nav
          aria-label="صفحات نتائج المطابقة"
          className="mt-4 flex min-w-0 flex-wrap items-center justify-between gap-3"
        >
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1 || query.isFetching}
            onClick={() => {
              setSelected([])
              setPage((current) => Math.max(current - 1, 1))
            }}
          >
            الصفحة السابقة
          </Button>
          <span aria-live="polite" className="text-sm">
            صفحة {formatNumber(page)} من {formatNumber(pageCount)}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={page >= pageCount || query.isFetching}
            onClick={() => {
              setSelected([])
              setPage((current) => Math.min(current + 1, pageCount))
            }}
          >
            الصفحة التالية
          </Button>
        </nav>
      </ContentCard>

      {dialogOpen ? (
        <dialog
          ref={repairDialog}
          onCancel={(event) => {
            event.preventDefault()
            if (!repairMutation.isPending) setDialogOpen(false)
          }}
          className="m-auto max-h-[90dvh] w-[min(90vw,42rem)] overflow-y-auto rounded-lg bg-background p-5 text-foreground shadow-xl backdrop:bg-foreground/40"
        >
          <section aria-labelledby="repair-title">
            <h2 id="repair-title" className="text-lg font-semibold">
              مراجعة إصلاح الأرصدة
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              ستُحدّث {formatNumber(selected.length)} صفوف في مستودع واحد من مجموع سجل الحركات. لا
              يتغير سجل الحركات، ولا يُرسل معرّف المستخدم أو قيمة معدّلة.
            </p>
            <div className="mt-4 min-w-0 overflow-x-auto">
              <table className="w-full min-w-[32rem] max-sm:min-w-[24rem] text-sm">
                <thead>
                  <tr>
                    <th className="p-2 text-start">المادة</th>
                    <th className="p-2 text-end">قبل</th>
                    <th className="p-2 text-end">بعد من السجل</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.map((row) => (
                    <tr key={row.materialId} className="border-t">
                      <td className="p-2">{row.materialNameAr}</td>
                      <td className="p-2 text-end" dir="ltr">
                        {row.cachedQuantity === null
                          ? 'لا يوجد صف'
                          : formatNumber(row.cachedQuantity)}
                      </td>
                      <td className="p-2 text-end" dir="ltr">
                        {formatNumber(row.ledgerQuantity)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label htmlFor="repair-reason" className="mt-4 block text-sm font-medium">
              سبب الإصلاح (١–٥٠٠ حرف)
            </label>
            <textarea
              id="repair-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              rows={3}
              className="mt-2 w-full rounded-md border bg-background p-3 focus-visible:outline-2 focus-visible:outline-primary"
              aria-describedby="reason-count"
            />
            <p id="reason-count" className="mt-1 text-sm text-muted-foreground">
              {formatNumber(reason.trim().length)} / {formatNumber(500)}
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={repairMutation.isPending}
                onClick={() => setDialogOpen(false)}
              >
                عودة للمراجعة
              </Button>
              <Button
                type="button"
                variant="destructive"
                loading={repairMutation.isPending}
                disabled={
                  repairMutation.isPending ||
                  reason.trim().length < 1 ||
                  reason.trim().length > 500 ||
                  selected.length < 1 ||
                  new Set(selected.map((row) => row.warehouseId)).size !== 1
                }
                onClick={() => void submitRepair()}
              >
                تأكيد الإصلاح
              </Button>
            </div>
          </section>
        </dialog>
      ) : null}
      <p className="text-sm text-muted-foreground">
        <Link className="underline-offset-4 hover:underline" to={ROUTE_PATHS.inventoryBalances}>
          العودة إلى أرصدة المخزون
        </Link>
      </p>
    </main>
  )
}

export default InventoryBalanceReconciliationPage
