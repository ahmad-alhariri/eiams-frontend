import { IconArrowRight, IconEdit } from '@tabler/icons-react'
import { useCallback, useState } from 'react'
import { useNavigate, useParams } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { SiteFormDialog } from '@/modules/organization/components/site-form-dialog'
import { useUpdateSiteMutation } from '@/modules/organization/hooks/use-site-mutations'
import { useActiveOrganization } from '@/modules/organization/hooks/use-active-organization'
import { useSiteQuery } from '@/modules/organization/hooks/use-organization-queries'
import {
  governorateLabelAr,
  toUpdateSiteRequest,
  type SiteFormValues,
} from '@/modules/organization/schemas/site.schemas'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { OrganizationPageShell } from '@/modules/organization/components/organization-page-shell'
import { PageHeader } from '@/shared/layout/page-header'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { Button } from '@/shared/ui/button'
import { toast } from '@/shared/ui/toast-manager'

/**
 * Read-only, contract-backed site profile. Related operational records remain
 * outside this page until v1 exposes a dedicated site relationship endpoint.
 *
 * Every field rendered here is one the projection actually serves: `name`,
 * `code`, `location`, `governorateCode`, `status` and `organizationId`. The
 * previous version rendered `nameAr`, `governorate` and `address`, none of which
 * the backend serves.
 */
function SiteDetailPage() {
  const { siteId } = useParams<{ siteId: string }>()
  const navigate = useNavigate()
  const { has } = usePermission()
  const siteQuery = useSiteQuery(siteId)
  // A site carries only its owning organization's `organizationId`, so the
  // human-readable name comes from the active organization read.
  const organizationQuery = useActiveOrganization()
  const updateMutation = useUpdateSiteMutation()
  const submitFeedback = useSubmitFeedback()
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false)
  const site = siteQuery.data
  const canManage = has('organization.manage')

  const returnToSites = useCallback(() => navigate(ROUTE_PATHS.organizationSites), [navigate])
  const closeEditDialog = useCallback((open: boolean) => {
    if (!open) setIsEditDialogOpen(false)
  }, [])

  const submitForm = useCallback(
    async (values: SiteFormValues) => {
      if (site === undefined) return

      await submitFeedback(async () => {
        // `updateSite` answers with an EMPTY body; nothing is read off it.
        await updateMutation.mutateAsync({
          siteId: site.id,
          request: toUpdateSiteRequest(values),
        })
        setIsEditDialogOpen(false)
        toast.success({ title: 'تم حفظ تعديلات الموقع.' })
      })
    },
    [site, submitFeedback, updateMutation],
  )

  if (siteId === undefined || siteId === '') {
    return (
      <div dir="rtl" className="min-w-0">
        <ErrorState
          title="تعذّر تحديد الموقع"
          description="رابط الموقع غير مكتمل. ارجع إلى قائمة المواقع ثم اختر موقعاً صالحاً."
          action={
            <Button type="button" onClick={returnToSites}>
              العودة إلى المواقع
            </Button>
          }
        />
      </div>
    )
  }

  if (siteQuery.isPending) {
    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader title="تفاصيل الموقع" />
        <ContentCard>
          <LoadingSpinner className="min-h-48" label="جارٍ تحميل تفاصيل الموقع..." />
        </ContentCard>
      </div>
    )
  }

  if (siteQuery.isError || site === undefined) {
    return (
      <div dir="rtl" className="min-w-0">
        <ErrorState
          title="تعذّر تحميل تفاصيل الموقع"
          description="تعذّر جلب بيانات الموقع. تحقق من الاتصال ثم أعد المحاولة."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" onClick={() => void siteQuery.refetch()}>
                إعادة المحاولة
              </Button>
              <Button type="button" variant="outline" onClick={returnToSites}>
                العودة إلى المواقع
              </Button>
            </div>
          }
        />
      </div>
    )
  }

  return (
    <OrganizationPageShell
      titleAr={site.name}
      subtitle={`رمز الموقع: ${site.code}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {canManage ? (
            <Button type="button" onClick={() => setIsEditDialogOpen(true)}>
              <IconEdit aria-hidden data-icon="inline-start" />
              تعديل الموقع
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={returnToSites}>
            <IconArrowRight aria-hidden data-icon="inline-start" />
            العودة إلى المواقع
          </Button>
        </div>
      }
    >
      <ContentCard title="بيانات الموقع" description="بيانات مرجعية للقراءة ضمن نطاق العمل الحالي.">
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <DetailField label="اسم الموقع">{site.name}</DetailField>
          <DetailField label="رمز الموقع" ltr>
            {site.code}
          </DetailField>
          <DetailField label="المحافظة">
            {governorateLabelAr(site.governorateCode) ?? '—'}
          </DetailField>
          <DetailField label="الحالة">
            <StatusBadge entity="record" status={site.status} />
          </DetailField>
          <DetailField label="العنوان" className="sm:col-span-2">
            {site.location ?? '—'}
          </DetailField>
          <DetailField label="الجهة المالكة" className="sm:col-span-2">
            {site.organizationId === null
              ? '—'
              : organizationQuery.isPending
                ? 'جارٍ تحميل اسم الجهة المالكة...'
                : (organizationQuery.data?.name ?? 'تعذّر تحديد اسم الجهة المالكة')}
          </DetailField>
        </dl>
      </ContentCard>

      <SiteFormDialog
        open={isEditDialogOpen}
        site={site}
        isPending={updateMutation.isPending}
        onOpenChange={closeEditDialog}
        onSubmit={submitForm}
      />
    </OrganizationPageShell>
  )
}

export default SiteDetailPage
