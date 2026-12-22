import { useQuery } from '@tanstack/react-query'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { auditService } from '@/modules/audit/services/audit.service'
import type { ListAuditLogsQuery } from '@/modules/audit/types/audit.types'
import { OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'
import {
  keepPreviousDataInSameScope,
  queryKeys,
  RESOURCES,
  type ScopeCacheKey,
} from '@/shared/services/query-keys'

export const AUDIT_RESOURCE = RESOURCES.audit
const EMPTY_QUERY = {} as const
type AuditLogsPage = Awaited<ReturnType<typeof auditService.listAuditLogs>>

/**
 * The request fields that define WHICH rows a page represents. `page` and
 * `pageSize` are deliberately absent: paging within one filter set may keep the
 * previous rows on screen, but a different filter must never reuse them.
 */
const LIST_FILTER_KEYS = [
  'action',
  'entityId',
  'entityType',
  'fieldName',
  'fromUtc',
  'search',
  'toUtc',
  'userId',
] as const

function hasSameListFilters(previousFilters: unknown, query: ListAuditLogsQuery): boolean {
  if (typeof previousFilters !== 'object' || previousFilters === null) {
    return false
  }
  const previous = previousFilters as Record<string, unknown>
  return LIST_FILTER_KEYS.every((key) => previous[key] === query[key])
}

export const auditQueryKeys = {
  logs: (scope: ScopeCacheKey, query: ListAuditLogsQuery) =>
    queryKeys.scoped(scope, AUDIT_RESOURCE, 'logs', query),
  log: (scope: ScopeCacheKey, auditLogId: string) =>
    queryKeys.scoped(scope, AUDIT_RESOURCE, 'logs', auditLogId),
}

function useActiveScopeCacheKey() {
  return useActiveScopeContext().activeScopeCacheKey
}

export type AuditLogsQueryOptions = {
  /**
   * Lets the caller hold the read while a filter it owns is not a value the
   * server can bind (e.g. a half-typed `entityId`). Defaults to enabled.
   */
  enabled?: boolean
}

/** Server-paginated, fixed-order audit headers. */
export function useAuditLogsQuery(
  query: ListAuditLogsQuery = EMPTY_QUERY,
  options: AuditLogsQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  const keepSameScope = keepPreviousDataInSameScope(scope)
  return useQuery({
    placeholderData: (previousData: AuditLogsPage | undefined, previousQuery) => {
      // The list key ends in its request filters. Do not reuse a previous
      // page's rows or totals under a different filter (entity type, search,
      // id, …): they would read as matches for the new one.
      const previousFilters = previousQuery?.queryKey.at(-1)
      return hasSameListFilters(previousFilters, query)
        ? keepSameScope(previousData, previousQuery)
        : undefined
    },
    queryKey:
      scope === undefined
        ? queryKeys.unscoped(AUDIT_RESOURCE, 'logs', query)
        : auditQueryKeys.logs(scope, query),
    queryFn: ({ signal }) => auditService.listAuditLogs(query, { signal }),
    enabled: scope !== undefined && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

/** One immutable audit operation and its ordered, server-redacted field diff. */
export function useAuditLogQuery(auditLogId: string | undefined) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    queryKey:
      scope === undefined || auditLogId === undefined
        ? queryKeys.unscoped(AUDIT_RESOURCE, 'logs', auditLogId)
        : auditQueryKeys.log(scope, auditLogId),
    queryFn: ({ signal }) => auditService.getAuditLog(auditLogId ?? '', { signal }),
    enabled: scope !== undefined && auditLogId !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}
