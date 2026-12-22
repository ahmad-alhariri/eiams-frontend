import { IconUserCircle } from '@tabler/icons-react'

import { useCachedSession } from '@/modules/auth/hooks/use-cached-session'
import {
  toSessionScopeLabel,
  toSessionUserDisplayName,
  toSessionUserInitials,
} from '@/modules/auth/services/session-display'
import { EmptyState } from '@/shared/feedback/empty-state'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'

/**
 * Read-only own-profile page (FQ04-PROFILE).
 *
 * This surface renders ONLY the already-authoritative `SessionResponse`
 * projection, read through `useCachedSession()` — the same cache observer
 * the header user menu (`SessionUserMenu`) and the sidebar use. That hook
 * is `enabled: false`, so mounting this page never issues a second
 * `/auth/session` request; the application root owns hydration. There is
 * deliberately no account id in the URL, no edit affordance and no
 * preference surface: the session endpoint is the only source, and the
 * route guard (not this page) owns admission.
 *
 * Every visible value comes from that projection: the full name and the
 * avatar monogram through the shared `session-display` helpers (the same
 * derivation the header renders), the role through the server's Arabic
 * `role.nameAr`, and the current scope through `toSessionScopeLabel`. The
 * linked employee row appears only when the projection actually carries
 * an employee name. With no cached session the page degrades to a
 * deliberate empty state and renders no user data at all.
 */
function ProfilePage() {
  const session = useCachedSession()

  if (session === undefined) {
    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader
          title="الملف الشخصي"
          subtitle="يعرض هذا الملف بيانات المستخدم الحالي كما هي مسجلة في الجلسة النشطة."
        />
        <EmptyState
          icon={<IconUserCircle className="size-12" aria-hidden />}
          title="لا توجد جلسة نشطة"
          description="لم يتم تحميل جلسة مستخدم نشطة، لذلك لا توجد بيانات شخصية لعرضها هنا."
        />
      </div>
    )
  }

  const displayName = toSessionUserDisplayName(session.user)
  const initials = toSessionUserInitials(session.user)

  const email = session.user.email?.trim() ?? ''
  const roleLabel = session.role.nameAr?.trim() || session.role.name?.trim() || '—'

  // The scope TYPE drives the Arabic label (`toSessionScopeLabel`). For a
  // Site/Warehouse scope the server's own `scopeName` names the concrete
  // site or warehouse, so it follows the type label; for Enterprise the
  // server name is the English word "Enterprise" and is never shown.
  const scopeTypeLabel = toSessionScopeLabel(session.activeScope)
  const scopeName = session.activeScope.scopeName?.trim() ?? ''
  const scopeLabel =
    scopeTypeLabel === undefined
      ? scopeName.length > 0
        ? scopeName
        : 'نطاق العمل غير محدد'
      : session.activeScope.scopeType !== 'Enterprise' &&
          scopeName.length > 0 &&
          scopeName !== scopeTypeLabel
        ? `${scopeTypeLabel} — ${scopeName}`
        : scopeTypeLabel

  const employeeName = session.user.employeeName?.trim() ?? ''

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="الملف الشخصي"
        subtitle="يعرض هذا الملف بيانات المستخدم الحالي كما هي مسجلة في الجلسة النشطة."
      />
      <ContentCard
        title="بيانات الحساب"
        titleAs="h2"
        description="معلومات حسابك الحالي كما وردت في الجلسة النشطة. هذه الصفحة للاطلاع فقط ولا تتيح تعديل أي بيان."
      >
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="flex size-14 shrink-0 items-center justify-center rounded-full bg-golden-wheat text-lg font-bold text-forest"
          >
            {initials}
          </span>
          <p className="min-w-0 truncate text-lg font-semibold text-foreground">{displayName}</p>
        </div>
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <DetailField label="الاسم الكامل">{displayName}</DetailField>
          <DetailField label="البريد الإلكتروني" ltr>
            <span className="break-all">{email.length > 0 ? email : '—'}</span>
          </DetailField>
          <DetailField label="الدور">{roleLabel}</DetailField>
          <DetailField label="نطاق العمل الحالي">{scopeLabel}</DetailField>
          {employeeName.length > 0 ? (
            <DetailField label="الموظف المرتبط">{employeeName}</DetailField>
          ) : null}
        </dl>
      </ContentCard>
    </div>
  )
}

export default ProfilePage
