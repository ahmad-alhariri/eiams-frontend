import { IconArrowUpRight, IconCircleCheck, IconEdit, IconPlus } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'
import { generatePath, Link, useNavigate } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { WarehouseFormDialog } from '@/modules/warehouse/components/warehouse-form-dialog'
import {
  useCreateWarehouseMutation,
  useUpdateWarehouseMutation,
} from '@/modules/warehouse/hooks/use-warehouse-mutations'
import { useSitesQuery } from '@/modules/organization/hooks/use-organization-queries'
import { useWarehousesQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'
import {
  toCreateWarehouseRequest,
  toUpdateWarehouseRequest,
  type WarehouseFormValues,
} from '@/modules/warehouse/schemas/warehouse.schemas'
import type { ListWarehousesQuery } from '@/modules/warehouse/types/warehouse.types'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { Button } from '@/shared/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { pageRows } from '@/shared/utils/table-data'
import type { RecordStatus, Warehouse } from '@/modules/warehouse/types/warehouse.api-types'

const warehouseColumnHelper = createColumnHelper<typeof dataTableFeatures, Warehouse>()

// Recommended follow-ups shown only after a successful CREATE. The warehouse
// detail page already hosts each of these entry points; this list just points
// the operator at them with the new warehouse's authoritative id.
const NEXT_STEPS = [
  'إضافة قدرات المستودع',
  'إعدادات المواد',
  'تهيئة الرصيد الصفري عند الحاجة',
] as const

function isRecordStatus(value: string | null): value is RecordStatus {
  return value === 'Active' || value === 'Inactive'
}

/**
 * Contract-backed, scoped warehouse directory. The server owns paging,
 * search, and the two supported list filters; this page never creates a local
 * warehouse collection or exposes write behaviour.
 */
function WarehousesListPage() {
  const navigate = useNavigate()
  const { has } = usePermission()
  const canManage = has('warehouse.manage')
  // `GET /sites` is guarded by `organization.view` on the server
  // (GetSitesController.cs:19, PermissionCodes.Sites.View), which a
  // warehouse-only reader does not hold. The sites list is an OPTIONAL
  // label/filter source here, so its absence must never block the warehouse
  // read: skip the request entirely rather than let a 403 fail the page.
  const canViewSites = has('organization.view')
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [search, setSearch] = useState('')
  const [siteId, setSiteId] = useState<string | undefined>()

  // Clear the retained selection when organization.view is revoked, so a
  // later re-grant starts from "all sites" instead of silently re-applying a
  // filter the user could not see in the meantime. React's documented
  // "adjust state during render" pattern: an effect would clear the state only
  // AFTER the first unauthorized render, leaving that render free to hand the
  // stale siteId to the warehouse query.
  const [siteIdPermission, setSiteIdPermission] = useState(canViewSites)
  if (siteIdPermission !== canViewSites) {
    setSiteIdPermission(canViewSites)
    if (!canViewSites && siteId !== undefined) {
      setSiteId(undefined)
    }
  }

  // Derive the effective filter during render as well, so the query never
  // sends a siteId the current permissions cannot honour, not even once.
  const effectiveSiteId = canViewSites ? siteId : undefined
  const [status, setStatus] = useState<RecordStatus | undefined>()
  const [dialogWarehouse, setDialogWarehouse] = useState<Warehouse | null | undefined>(undefined)
  // Set only from the id returned by a successful create, so the next-steps
  // surface can never appear for an edit or for a failed save.
  const [createdWarehouseId, setCreatedWarehouseId] = useState<string | null>(null)

  const warehousesQueryInput = useMemo<ListWarehousesQuery>(
    () => ({
      // One-based on BOTH sides: `useServerPagination` and DataTableServer are
      // 1-based, and so is the wire (`PaginationQueryParameters.Page` is
      // `Range(1, …)`). `warehouse.service.listWarehouses` forwards `page`
      // verbatim (it does not convert), so a `page: currentPage - 1` here sent
      // `page=0`, which the backend rejects with 400 on every load. The sibling
      // `warehouse-material-settings-overview.tsx` already passes one-based.
      page: currentPage,
      pageSize,
      ...(search === '' ? {} : { search }),
      ...(effectiveSiteId === undefined ? {} : { siteId: effectiveSiteId }),
      ...(status === undefined ? {} : { status }),
    }),
    [currentPage, pageSize, search, effectiveSiteId, status],
  )
  const warehousesQuery = useWarehousesQuery(warehousesQueryInput)
  // One-based like every other list read (org.service clamps anyway, so this is
  // the honest value rather than a lying zero).
  const sitesQuery = useSitesQuery(
    { page: 1, pageSize: MAX_WIRE_PAGE_SIZE },
    { enabled: canViewSites },
  )
  const createMutation = useCreateWarehouseMutation()
  const updateMutation = useUpdateWarehouseMutation()
  const submitFeedback = useSubmitFeedback()

  // `siteId` is a FLAT field on a warehouse record — the wire carries no nested
  // site object and no site label. The sites list already feeds the filter, so
  // the same dataset joins the label by id.
  // Guard the join with the permission, not just the query state: a disabled
  // query can still expose data cached by an earlier authorized session/scope,
  // and a stale label would be shown to a user who may no longer read sites.
  const siteNameById = useMemo(
    () =>
      new Map(
        (canViewSites ? (sitesQuery.data?.items ?? []) : []).map((site) => [site.id, site.name]),
      ),
    [canViewSites, sitesQuery.data],
  )

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setPage(1)
      setSearch(nextSearch)
    },
    [setPage],
  )

  const handleSiteChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setSiteId(value === null || value === 'all' ? undefined : value)
    },
    [setPage],
  )

  const handleStatusChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setStatus(isRecordStatus(value) ? value : undefined)
    },
    [setPage],
  )

  const openCreate = useCallback(() => setDialogWarehouse(null), [])
  const openEdit = useCallback((warehouse: Warehouse) => setDialogWarehouse(warehouse), [])
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogWarehouse(undefined)
  }, [])
  // The detail path comes from the route registry, and the id is the one the
  // create response returned — never a row re-read from a stale list.
  const openCreatedWarehouse = useCallback(() => {
    if (createdWarehouseId === null) return
    setCreatedWarehouseId(null)
    navigate(generatePath(ROUTE_PATHS.warehouseDetail, { warehouseId: createdWarehouseId }))
  }, [createdWarehouseId, navigate])
  const submitForm = useCallback(
    async (values: WarehouseFormValues) => {
      const warehouse = dialogWarehouse ?? null
      await submitFeedback(async () => {
        if (warehouse === null) {
          const created = await createMutation.mutateAsync(toCreateWarehouseRequest(values))
          // Close the form first, then surface the next steps with the
          // authoritative id. Edit intentionally never reaches this state.
          setDialogWarehouse(undefined)
          setCreatedWarehouseId(created.id)
        } else {
          await updateMutation.mutateAsync({
            warehouseId: warehouse.id,
            request: toUpdateWarehouseRequest(values, warehouse),
          })
          setDialogWarehouse(undefined)
        }
      })
    },
    [createMutation, dialogWarehouse, submitFeedback, updateMutation],
  )

  const columns = useMemo(
    () =>
      warehouseColumnHelper.columns([
        warehouseColumnHelper.accessor('name', {
          id: 'name',
          header: 'اسم المستودع',
          cell: ({ getValue, row }) => (
            <Link
              className="font-semibold text-foreground underline-offset-4 hover:underline"
              to={ROUTE_PATHS.warehouseDetail.replace(':warehouseId', row.original.id)}
            >
              {getValue()}
            </Link>
          ),
        }),
        warehouseColumnHelper.accessor('code', {
          id: 'code',
          header: 'الرمز',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        warehouseColumnHelper.accessor((warehouse) => siteNameById.get(warehouse.siteId) ?? '—', {
          id: 'site',
          header: 'الموقع',
        }),
        warehouseColumnHelper.accessor('warehouseType', {
          id: 'warehouseType',
          header: 'نوع المستودع',
        }),
        warehouseColumnHelper.accessor('status', {
          id: 'status',
          header: 'الحالة',
          cell: ({ getValue }) => <StatusBadge entity="record" status={getValue()} />,
        }),
        ...(canManage
          ? [
              warehouseColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`تعديل ${row.original.name}`}
                    onClick={() => openEdit(row.original)}
                  >
                    <IconEdit aria-hidden />
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [canManage, openEdit, siteNameById],
  )

  const page = warehousesQuery.data

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="المستودعات"
        subtitle="دليل المستودعات المخوّلة ضمن نطاق العمل الحالي، للعرض والبحث فقط."
        toolbar={
          <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-3">
            {canViewSites ? (
              <div className="flex min-w-44 flex-col gap-2">
                <span className="text-sm font-medium text-foreground">الموقع</span>
                <Select value={siteId ?? 'all'} onValueChange={handleSiteChange}>
                  <SelectTrigger aria-label="تصفية حسب الموقع">
                    <SelectValue>{siteId === undefined ? 'كل المواقع' : undefined}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">كل المواقع</SelectItem>
                    {sitesQuery.data?.items.map((site) => (
                      <SelectItem key={site.id} value={site.id}>
                        {site.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="flex min-w-36 flex-col gap-2">
              <span className="text-sm font-medium text-foreground">الحالة</span>
              <Select value={status ?? 'all'} onValueChange={handleStatusChange}>
                <SelectTrigger aria-label="تصفية حسب حالة المستودع">
                  <SelectValue>
                    {status === undefined ? 'كل الحالات' : status === 'Active' ? 'نشط' : 'غير نشط'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل الحالات</SelectItem>
                  <SelectItem value="Active">نشط</SelectItem>
                  <SelectItem value="Inactive">غير نشط</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {canManage ? (
              <div className="flex items-end">
                <Button type="button" onClick={openCreate}>
                  <IconPlus aria-hidden data-icon="inline-start" />
                  إضافة مستودع
                </Button>
              </div>
            ) : null}
          </div>
        }
      />

      <ContentCard
        title="قائمة المستودعات"
        description="ابحث بالاسم أو الرمز، وصفِّ النتائج حسب الموقع أو الحالة. تُنفَّذ النتائج والترقيم في الخادم."
      >
        <DataTableServer
          columns={columns}
          data={pageRows(page, warehousesQuery.isError)}
          isLoading={warehousesQuery.isLoading}
          isFetching={warehousesQuery.isFetching}
          isError={warehousesQuery.isError}
          onRetry={() => void warehousesQuery.refetch()}
          errorTitle="تعذّر تحميل المستودعات"
          errorMessage="تعذّر جلب قائمة المستودعات. حاول مرة أخرى."
          emptyTitle="لا توجد مستودعات"
          emptyDescription="لم يتم العثور على مستودعات تطابق معايير البحث الحالية."
          emptyAction={
            canManage ? (
              <Button type="button" onClick={openCreate}>
                إضافة مستودع
              </Button>
            ) : undefined
          }
          page={currentPage}
          pageSize={pageSize}
          totalCount={page?.totalItems ?? null}
          totalPages={page?.totalPages ?? null}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          searchPlaceholder="ابحث بالاسم أو الرمز..."
        />
        {canViewSites ? (
          <ReferenceLimitNote
            loadedCount={sitesQuery.data?.items.length}
            totalCount={sitesQuery.data?.totalItems}
            hint="تُعرض المواقع من أول مئة موقع فقط في مرشّح التصفية."
          />
        ) : null}
      </ContentCard>
      <WarehouseFormDialog
        open={dialogWarehouse !== undefined}
        warehouse={dialogWarehouse ?? null}
        isPending={createMutation.isPending || updateMutation.isPending}
        onOpenChange={closeDialog}
        onSubmit={submitForm}
      />
      <Dialog
        open={createdWarehouseId !== null}
        onOpenChange={(open) => {
          if (!open) setCreatedWarehouseId(null)
        }}
      >
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <IconCircleCheck aria-hidden className="text-success" />
              تم إنشاء المستودع بنجاح
            </DialogTitle>
            <DialogDescription>أكمل إعداد المستودع الجديد بالخطوات التالية:</DialogDescription>
          </DialogHeader>
          <ol className="grid list-inside list-decimal gap-2 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-foreground">
            {NEXT_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <DialogFooter>
            <Button type="button" onClick={openCreatedWarehouse} data-icon="inline-start">
              <IconArrowUpRight aria-hidden data-icon="inline-start" />
              فتح تفاصيل المستودع
            </Button>
            <Button type="button" variant="outline" onClick={() => setCreatedWarehouseId(null)}>
              البقاء في القائمة
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default WarehousesListPage
