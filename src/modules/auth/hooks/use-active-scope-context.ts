import { toScopeCacheKey } from '@/modules/auth/services/active-scope-context'
import { useCachedSession } from '@/modules/auth/hooks/use-cached-session'

/**
 * Reads the sole cached server session and exposes its server-assigned active
 * scope. The scope is read-only: the backend owns scope assignment, so this hook
 * intentionally exposes no mutation.
 */
export function useActiveScopeContext() {
  const session = useCachedSession()
  const activeScope = session?.activeScope
  const activeScopeCacheKey = activeScope === undefined ? undefined : toScopeCacheKey(activeScope)

  return {
    activeScope,
    activeScopeCacheKey,
  }
}
