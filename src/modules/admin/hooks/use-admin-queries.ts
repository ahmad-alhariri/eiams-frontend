import { useQuery } from '@tanstack/react-query'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { adminService } from '@/modules/admin/services/admin.service'
import type { ListUsersQuery } from '@/modules/admin/types/admin.types'
import { MASTER_DATA_STALE_TIME, OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'
import {
  keepPreviousDataInSameScope,
  queryKeys,
  RESOURCES,
  type ScopeCacheKey,
} from '@/shared/services/query-keys'

const ADMIN_RESOURCE = RESOURCES.admin
const EMPTY_QUERY = {} as const

export const adminQueryKeys = {
  permissions: (scope: ScopeCacheKey) => queryKeys.scoped(scope, ADMIN_RESOURCE, 'permissions'),
  roles: (scope: ScopeCacheKey) => queryKeys.scoped(scope, ADMIN_RESOURCE, 'roles'),
  role: (scope: ScopeCacheKey, roleId: string) =>
    queryKeys.scoped(scope, ADMIN_RESOURCE, 'roles', roleId),
  users: (scope: ScopeCacheKey, query: ListUsersQuery) =>
    queryKeys.scoped(scope, ADMIN_RESOURCE, 'users', query),
  user: (scope: ScopeCacheKey, userId: string) =>
    queryKeys.scoped(scope, ADMIN_RESOURCE, 'users', userId),
  // Singular resource: every user has exactly one role-and-scope assignment (D-SRS-01).
  userRoleScope: (scope: ScopeCacheKey, userId: string) =>
    queryKeys.scoped(scope, ADMIN_RESOURCE, 'users', userId, 'role-scope'),
}

function useActiveScopeCacheKey() {
  return useActiveScopeContext().activeScopeCacheKey
}

/** Permission codes are catalog reference data used by role administration. */
export function usePermissionsQuery() {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'permissions')
        : adminQueryKeys.permissions(scope),
    queryFn: ({ signal }) => adminService.listPermissions({ signal }),
    enabled: scope !== undefined,
    staleTime: MASTER_DATA_STALE_TIME,
  })
}

export function useRolesQuery(enabled = true) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'roles')
        : adminQueryKeys.roles(scope),
    queryFn: ({ signal }) => adminService.listRoles({ signal }),
    enabled: scope !== undefined && enabled,
    staleTime: MASTER_DATA_STALE_TIME,
  })
}

export function useRoleQuery(roleId: string | undefined) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined || roleId === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'roles', roleId)
        : adminQueryKeys.role(scope, roleId),
    queryFn: ({ signal }) => adminService.getRole(roleId ?? '', { signal }),
    enabled: scope !== undefined && roleId !== undefined,
    staleTime: MASTER_DATA_STALE_TIME,
  })
}

export function useUsersQuery(query: ListUsersQuery = EMPTY_QUERY) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    placeholderData: keepPreviousDataInSameScope(scope),
    queryKey:
      scope === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'users', query)
        : adminQueryKeys.users(scope, query),
    queryFn: ({ signal }) => adminService.listUsers(query, { signal }),
    enabled: scope !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

export function useUserQuery(userId: string | undefined) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined || userId === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'users', userId)
        : adminQueryKeys.user(scope, userId),
    queryFn: ({ signal }) => adminService.getUser(userId ?? '', { signal }),
    enabled: scope !== undefined && userId !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

/**
 * The user's sole role-and-scope assignment, or `null` while they have none.
 *
 * `null` is a successful result, not an error: the service maps the backend's
 * `AssignmentNotFound` 404 to `null`, so this query resolves normally for a user
 * whose assignment has not been made yet.
 */
export function useUserRoleScopeQuery(userId: string | undefined, enabled = true) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined || userId === undefined
        ? queryKeys.unscoped(ADMIN_RESOURCE, 'users', userId, 'role-scope')
        : adminQueryKeys.userRoleScope(scope, userId),
    queryFn: ({ signal }) => adminService.getUserRoleScope(userId ?? '', { signal }),
    enabled: enabled && scope !== undefined && userId !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}
