import { IconTools } from '@tabler/icons-react'
import { Link, useLocation } from 'react-router'

import { ROUTE_METADATA, ROUTE_PATHS } from '@/config/routes'
import { resolveRouteTrail } from '@/shared/layout/header/breadcrumb-utils'
import { EmptyState } from '@/shared/feedback/empty-state'

/**
 * Temporary route-level surface for v1 modules whose feature delivery has not
 * started yet. It deliberately owns no data, actions, or domain decisions:
 * guards still run before it renders and the eventual module replaces only its
 * lazy registry entry.
 */
function RoutePlaceholderPage() {
  const { pathname } = useLocation()
  const routeKey = resolveRouteTrail(pathname)?.at(-1)
  const labelAr = routeKey === undefined ? 'هذه الصفحة' : ROUTE_METADATA[routeKey].labelAr
  const isSettings = routeKey === 'settings'

  return (
    <EmptyState
      icon={<IconTools className="size-12" aria-hidden />}
      title={isSettings ? 'لا توجد تفضيلات شخصية قابلة للتعديل' : labelAr}
      description={
        isSettings
          ? 'لا تتيح المنظومة حالياً إعدادات أو تفضيلات شخصية للتعديل. يمكنك الاطلاع على بيانات حسابك من الملف الشخصي.'
          : 'هذه الواجهة جاهزة ضمن خريطة التنقل، وسيُستكمل محتواها التشغيلي في مرحلة الوحدة المختصة.'
      }
      action={
        isSettings ? (
          <Link
            to={ROUTE_PATHS.profile}
            className="rounded-md text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            الانتقال إلى الملف الشخصي
          </Link>
        ) : undefined
      }
    />
  )
}

export default RoutePlaceholderPage
