import { IconLockAccess, IconShieldLock } from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router'

import { ROUTE_PATHS, type RouteKey } from '@/config/routes'
import { useCachedSession } from '@/modules/auth/hooks/use-cached-session'
import { useRoutePermission } from '@/modules/auth/hooks/use-permission'
import { useAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import { getSafeReturnPath } from '@/modules/auth/components/return-path'
import { FullPageSpinner } from '@/shared/feedback/full-page-spinner'
import { Button } from '@/shared/ui/button'

type RouteGuardProps = {
  children: ReactNode
}

type RouteAccessGuardProps = RouteGuardProps & {
  route: RouteKey
}

function AuthLoadingBoundary() {
  return (
    <main dir="rtl" aria-label="التحقق من الجلسة" className="min-h-dvh bg-background">
      <FullPageSpinner label="جارٍ التحقق من الجلسة..." />
    </main>
  )
}

/**
 * Contact-administrator state for an authenticated session that carries no
 * active scope. Scope assignment is server-owned, so this gate is terminal:
 * there is deliberately no selection UI or route to recover from.
 */
function ScopeUnavailable({ onRetry }: { onRetry?: () => void }) {
  return (
    <main
      dir="rtl"
      aria-labelledby="scope-unavailable-title"
      className="flex min-h-dvh items-center justify-center bg-background p-4 sm:p-8"
    >
      <section className="w-full max-w-lg rounded-2xl border border-border bg-popover p-8 text-center shadow-modal sm:p-10">
        <span
          className="mx-auto flex size-14 items-center justify-center rounded-full bg-muted text-primary"
          aria-hidden
        >
          <IconLockAccess className="size-7" />
        </span>
        <h1 id="scope-unavailable-title" className="mt-5 text-2xl font-bold text-foreground">
          لا يتوفر نطاق عمل
        </h1>
        <p className="mt-3 leading-7 text-muted-foreground">
          لا توجد صلاحيات نطاق فعّالة مرتبطة بحسابك حالياً. تواصل مع مسؤول النظام للمساعدة.
        </p>
        {onRetry ? (
          <Button className="mt-6" onClick={onRetry}>
            العودة إلى تسجيل الدخول
          </Button>
        ) : null}
      </section>
    </main>
  )
}

/**
 * Keeps public login content out of the app shell while hydration is pending
 * and sends already-authenticated users onward.
 */
function AnonymousRoute({ children }: RouteGuardProps) {
  const status = useAuthSessionStore((state) => state.status)
  const noAssignment = useAuthSessionStore((state) => state.noAssignment)
  const clearNoAssignment = useAuthSessionStore((state) => state.clearNoAssignment)
  const session = useCachedSession()
  const location = useLocation()

  if (status === 'initializing') {
    return <AuthLoadingBoundary />
  }

  if (status === 'unauthenticated' && noAssignment) {
    return <ScopeUnavailable onRetry={clearNoAssignment} />
  }

  if (status === 'unauthenticated') {
    return <>{children}</>
  }

  if (!session) {
    return <AuthLoadingBoundary />
  }

  const state = location.state as { from?: unknown } | null
  return <Navigate to={getSafeReturnPath(state?.from)} replace />
}

/**
 * Blocks all feature routes until an authenticated session carries the
 * server-assigned active scope. A session without one is denied outright,
 * because the backend exposes no scope-selection surface.
 */
function RequireActiveScope({ children }: RouteGuardProps) {
  const status = useAuthSessionStore((state) => state.status)
  const session = useCachedSession()
  const location = useLocation()

  if (status === 'initializing') {
    return <AuthLoadingBoundary />
  }

  if (status === 'unauthenticated') {
    const from = `${location.pathname}${location.search}${location.hash}`
    return <Navigate to={ROUTE_PATHS.login} state={{ from }} replace />
  }

  if (!session) {
    return <AuthLoadingBoundary />
  }

  // Redundant against the type, and deliberately kept. `SessionResponse.activeScope` is
  // required, so a well-typed payload cannot reach here without one; but this guard reads a
  // runtime payload from the network. An earlier version tested `scopeState ===
  // 'SelectionRequired'` and fell through to rendering children for every other value,
  // including undefined, so a session with no scope rendered the protected tree. Denying
  // on an absent scope is the fail-closed behaviour this bead exists to preserve.
  if (!session.activeScope) {
    return <ScopeUnavailable />
  }

  return <>{children}</>
}

function PermissionDenied() {
  return (
    <main
      dir="rtl"
      aria-labelledby="permission-denied-title"
      className="flex min-h-[24rem] items-center justify-center"
    >
      <section className="w-full max-w-lg rounded-2xl border border-border bg-popover p-8 text-center shadow-card">
        <IconShieldLock className="mx-auto size-10 text-destructive" aria-hidden />
        <h1 id="permission-denied-title" className="mt-4 text-xl font-bold text-foreground">
          ليست لديك صلاحية الوصول
        </h1>
        <p className="mt-2 leading-7 text-muted-foreground">
          لا تملك الصلاحية المطلوبة للوصول إلى هذه الصفحة ضمن نطاق العمل الحالي.
        </p>
        <Button nativeButton={false} className="mt-6" render={<Link to={ROUTE_PATHS.dashboard} />}>
          العودة إلى لوحة المعلومات
        </Button>
      </section>
    </main>
  )
}

/**
 * Composes the active-scope boundary with the canonical e06-t06 permission
 * predicate. It deliberately contains no role or permission-string logic.
 */
function RouteAccessGuard({ children, route }: RouteAccessGuardProps) {
  const hasRoutePermission = useRoutePermission(route)

  return (
    <RequireActiveScope>{hasRoutePermission ? children : <PermissionDenied />}</RequireActiveScope>
  )
}

export { AnonymousRoute, AuthLoadingBoundary, RequireActiveScope, RouteAccessGuard }
