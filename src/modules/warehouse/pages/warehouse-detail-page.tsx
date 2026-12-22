import { IconArrowRight, IconEdit, IconPackage, IconPower } from '@tabler/icons-react'
import { useCallback, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { useSitesQuery } from '@/modules/organization/hooks/use-organization-queries'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { WarehouseCapabilitiesOverview } from '@/modules/warehouse/components/warehouse-capabilities-overview'
import { WarehouseMaterialSettingsOverview } from '@/modules/warehouse/components/warehouse-material-settings-overview'
import { WarehouseFormDialog } from '@/modules/warehouse/components/warehouse-form-dialog'
import { WarehouseInitializationBadge } from '@/modules/warehouse/components/warehouse-initialization-badge'
import { InitializeWarehouseZeroStockDialog } from '@/modules/warehouse/components/initialize-warehouse-zero-stock-dialog'
import {
  useUpdateWarehouseMutation,
  useSetWarehouseStatusMutation,
} from '@/modules/warehouse/hooks/use-warehouse-mutations'
import {
  useWarehouseInitializationStateQuery,
  useWarehouseQuery,
} from '@/modules/warehouse/hooks/use-warehouse-queries'
import {
  toUpdateWarehouseRequest,
  type WarehouseFormValues,
} from '@/modules/warehouse/schemas/warehouse.schemas'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'
import { Button } from '@/shared/ui/button'

/** Contract-backed warehouse profile. Capabilities and material settings stay in their dedicated flows. */
function WarehouseDetailPage() {
  const { warehouseId } = useParams<{ warehouseId: string }>()
  const navigate = useNavigate()
  const { has } = usePermission()
  // `GET /sites` is guarded by `organization.view` on the server
  // (GetSitesController.cs:19, PermissionCodes.Sites.View). The site label is
  // OPTIONAL enrichment of a warehouse read, so a warehouse-only actor skips
  // the request instead of receiving a 403 alongside their valid warehouse.
  const canViewSites = has('organization.view')
  const warehouseQuery = useWarehouseQuery(warehouseId)
  // One-based: org.service clamps a page below 1, and 1 is the honest value.
  const sitesQuery = useSitesQuery(
    { page: 1, pageSize: MAX_WIRE_PAGE_SIZE },
    { enabled: canViewSites },
  )
  const initializationQuery = useWarehouseInitializationStateQuery(warehouseId)
  const updateMutation = useUpdateWarehouseMutation()
  // The status route is the only way to flip Active/Inactive on a warehouse;
  // the update body deliberately carries no `status`.
  const statusMutation = useSetWarehouseStatusMutation()
  const { confirm, element: confirmElement } = useConfirm()
  const submitFeedback = useSubmitFeedback()
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false)
  const [isZeroStockDialogOpen, setIsZeroStockDialogOpen] = useState(false)
  const warehouse = warehouseQuery.data
  const canManage = has('warehouse.manage')
  // The zero-stock mutation is gated by `document.create` at Warehouse
  // scope (D-RBAC-02): a Site/Enterprise Manager cannot invoke it even
  // by direct API call, so hiding the trigger at the UI layer is the
  // honest answer.
  const canCreateDocument = has('document.create')
  const returnToWarehouses = useCallback(() => navigate(ROUTE_PATHS.warehouses), [navigate])

  // The wire carries a flat `siteId` and no site label, so the name comes from
  // the sites list rather than from the warehouse record.
  // The permission guard also covers a disabled query's cached data: an
  // earlier authorized read must not leak a stale site label to a user who can
  // no longer view sites. Unresolved labels keep the existing dash fallback.
  const siteName = useMemo(
    () =>
      canViewSites
        ? sitesQuery.data?.items.find((site) => site.id === warehouse?.siteId)?.name
        : undefined,
    [canViewSites, sitesQuery.data, warehouse?.siteId],
  )

  const submitForm = useCallback(
    async (values: WarehouseFormValues) => {
      if (warehouse === undefined) return
      await submitFeedback(async () => {
        await updateMutation.mutateAsync({
          warehouseId: warehouse.id,
          request: toUpdateWarehouseRequest(values, warehouse),
        })
        setIsEditDialogOpen(false)
      })
    },
    [submitFeedback, updateMutation, warehouse],
  )

  // Confirmation first, then the status command with the rowVersion the read
  // served. The mutation owns the Arabic toasts and, on a 409, invalidates the
  // warehouse resource so this page refetches the authoritative status and
  // version instead of keeping the rejected one.
  const toggleStatus = useCallback(async () => {
    if (warehouse === undefined) return
    const nextStatus = warehouse.status === 'Active' ? 'Inactive' : 'Active'
    const result = await confirm(
      nextStatus === 'Inactive'
        ? {
            title: 'تأكيد تعطيل المستودع',
            message:
              'سيصبح المستودع غير نشط، ولن تُقبل عليه عمليات مخزون جديدة. يمكن تفعيله مجدداً لاحقاً.',
            variant: 'destructive',
            confirmLabel: 'تعطيل المستودع',
            cancelLabel: 'إلغاء',
          }
        : {
            title: 'تأكيد تفعيل المستودع',
            message:
              'سيعود المستودع نشطاً وقابلاً لعمليات المخزون. إن كانت لديه عمليات مخزون ممنوحة دون قدرة على الاحتفاظ بالمخزون فقد يطلب الخادم مراجعة القدرات.',
            confirmLabel: 'تفعيل المستودع',
            cancelLabel: 'إلغاء',
          },
    )
    if (!result.confirmed) return
    statusMutation.mutate({
      warehouseId: warehouse.id,
      status: nextStatus,
      expectedRowVersion: warehouse.rowVersion,
    })
  }, [confirm, statusMutation, warehouse])

  if (warehouseId === undefined || warehouseId === '')
    return (
      <div dir="rtl" className="min-w-0">
        <ErrorState
          title="تعذّر تحديد المستودع"
          description="رابط المستودع غير مكتمل. ارجع إلى القائمة ثم اختر مستودعاً صالحاً."
          action={
            <Button type="button" onClick={returnToWarehouses}>
              العودة إلى المستودعات
            </Button>
          }
        />
      </div>
    )
  if (warehouseQuery.isPending)
    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader title="تفاصيل المستودع" />
        <ContentCard>
          <LoadingSpinner className="min-h-48" label="جارٍ تحميل تفاصيل المستودع..." />
        </ContentCard>
      </div>
    )
  if (warehouseQuery.isError || warehouse === undefined)
    return (
      <div dir="rtl" className="min-w-0">
        <ErrorState
          title="تعذّر تحميل تفاصيل المستودع"
          description="تعذّر جلب بيانات المستودع. تحقق من الاتصال ثم أعد المحاولة."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" onClick={() => void warehouseQuery.refetch()}>
                إعادة المحاولة
              </Button>
              <Button type="button" variant="outline" onClick={returnToWarehouses}>
                العودة إلى المستودعات
              </Button>
            </div>
          }
        />
      </div>
    )

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title={warehouse.name}
        subtitle={`رمز المستودع: ${warehouse.code}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canManage ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void toggleStatus()}
                loading={statusMutation.isPending}
                data-testid="warehouse-status-toggle"
              >
                <IconPower aria-hidden data-icon="inline-start" />
                {warehouse.status === 'Active' ? 'تعطيل المستودع' : 'تفعيل المستودع'}
              </Button>
            ) : null}
            {canManage ? (
              <Button type="button" onClick={() => setIsEditDialogOpen(true)}>
                <IconEdit aria-hidden data-icon="inline-start" />
                تعديل المستودع
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={returnToWarehouses}>
              <IconArrowRight aria-hidden data-icon="inline-start" />
              العودة إلى المستودعات
            </Button>
          </div>
        }
      />
      <ContentCard
        title="بيانات المستودع"
        description="بيانات مرجعية للقراءة ضمن نطاق العمل الحالي."
      >
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <DetailField label="اسم المستودع">{warehouse.name}</DetailField>
          <DetailField label="رمز المستودع" ltr>
            {warehouse.code}
          </DetailField>
          <DetailField label="الموقع">{siteName ?? '—'}</DetailField>
          <DetailField label="نوع المستودع">{warehouse.warehouseType}</DetailField>
          <DetailField label="السماح بالتخزين">{warehouse.canHoldStock ? 'نعم' : 'لا'}</DetailField>
          <DetailField label="الحالة">
            <StatusBadge entity="record" status={warehouse.status} />
          </DetailField>
        </dl>
        {canViewSites ? (
          <ReferenceLimitNote
            loadedCount={sitesQuery.data?.items.length}
            totalCount={sitesQuery.data?.totalItems}
            hint="يُعرض اسم الموقع من أول مئة موقع فقط."
          />
        ) : null}
      </ContentCard>
      <ContentCard
        title="حالة تهيئة الرصيد الافتتاحي"
        description="حالة تهيئة المستودع للعمليات اللاحقة؛ لا يمكن تغييرها إلا عبر مستند افتتاحي أو تهيئة صريحة برصيد صفري."
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">الحالة الحالية:</span>
            <WarehouseInitializationBadge
              status={initializationQuery.data?.status}
              asOfDate={initializationQuery.data?.asOfDate}
            />
          </div>
          {canCreateDocument &&
          initializationQuery.data?.status === 'NotInitialized' &&
          initializationQuery.data?.isZeroStock === false ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsZeroStockDialogOpen(true)}
              data-testid="warehouse-zero-stock-trigger"
            >
              <IconPackage aria-hidden data-icon="inline-start" />
              تهيئة برصيد صفري
            </Button>
          ) : null}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          التهيئة برصيد صفري تسجّل المستودع كغير قابل للافتتاح الاعتيادي. إن كان المستودع يحوي
          مخزوناً فعلياً، استخدم نموذج الرصيد الافتتاحي داخله بدلاً من ذلك.
        </p>
      </ContentCard>
      <WarehouseCapabilitiesOverview warehouseId={warehouse.id} />
      <WarehouseMaterialSettingsOverview warehouseId={warehouse.id} />
      <WarehouseFormDialog
        open={isEditDialogOpen}
        warehouse={warehouse}
        isPending={updateMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setIsEditDialogOpen(false)
        }}
        onSubmit={submitForm}
      />
      <InitializeWarehouseZeroStockDialog
        warehouseId={warehouse.id}
        warehouseName={warehouse.name}
        open={isZeroStockDialogOpen}
        onOpenChange={setIsZeroStockDialogOpen}
        canInitialize={canCreateDocument}
      />
      {confirmElement}
    </div>
  )
}

export default WarehouseDetailPage
