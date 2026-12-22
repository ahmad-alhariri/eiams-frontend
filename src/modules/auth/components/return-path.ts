import { matchPath } from 'react-router'

import { ROUTE_PATHS, type RouteKey } from '@/config/routes'
import { getWiredRouteKeys } from '@/config/route-registry'

/**
 * Accept only same-origin paths that resolve to a wired application route.
 * Return paths are transient router state; they are never persisted.
 */
export function getSafeReturnPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\')
  ) {
    return ROUTE_PATHS.dashboard
  }

  try {
    const url = new URL(value, window.location.origin)
    if (url.origin !== window.location.origin || url.pathname === ROUTE_PATHS.login) {
      return ROUTE_PATHS.dashboard
    }

    const isRegisteredRoute = getWiredRouteKeys()
      .filter((key) => key !== 'login' && key !== 'notFound')
      .some((key: RouteKey) => matchPath({ path: ROUTE_PATHS[key], end: true }, url.pathname))

    return isRegisteredRoute ? `${url.pathname}${url.search}${url.hash}` : ROUTE_PATHS.dashboard
  } catch {
    return ROUTE_PATHS.dashboard
  }
}
