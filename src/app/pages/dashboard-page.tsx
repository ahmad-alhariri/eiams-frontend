import { IconChartBar } from '@tabler/icons-react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { DashboardPanel } from '@/modules/reports/components/dashboard-panel'
import { EmptyState } from '@/shared/feedback/empty-state'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'

/**
 * Dedicated dashboard route (`/`, DASH-1).
 *
 * The route itself stays behind the "any operational view" guard
 * (`ROUTE_METADATA.dashboard.permissionAny` in `@/config/routes`), so a session
 * holding any operational read reaches this page. The KPI surface behind it is a
 * reports projection and needs `report.view`: the panel — and therefore its
 * `/reports/dashboard` query — is mounted ONLY while that code is effective, so
 * a caller without it never issues the request. The alternative is the quiet
 * empty state below, never the route-level permission error.
 *
 * The reused `DashboardPanel` owns every server state: loading skeletons, the
 * normalized Arabic error with retry, and the empty counters card. This page
 * adds no metric of its own and computes nothing (D-RPT-02).
 */
function DashboardPage() {
  const { has } = usePermission()
  const canViewReports = has('report.view')

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="لوحة المعلومات"
        subtitle="نظرة عامة على المخزون والأصول والمستندات ضمن نطاق العمل الحالي. تُحتسب كل المؤشرات على الخادم."
      />

      {canViewReports ? (
        <ContentCard
          title="المؤشرات التشغيلية"
          description="ملخص مباشر من الخادم لنطاق العمل الحالي، يتجدد عند تغيير النطاق."
        >
          <DashboardPanel />
        </ContentCard>
      ) : (
        <EmptyState
          icon={<IconChartBar className="size-12" aria-hidden />}
          title="لوحة المؤشرات غير متاحة"
          description="لا تتضمن صلاحياتك الحالية عرض التقارير، لذا لا تُعرض هنا أي مؤشرات. تبقى بقية أقسام النظام متاحة وفق صلاحياتك."
        />
      )}
    </div>
  )
}

export default DashboardPage
