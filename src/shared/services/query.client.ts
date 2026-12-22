import { MutationCache, QueryClient } from '@tanstack/react-query'

import { RESOURCES, SCOPED_PREFIX, UNSCOPED_PREFIX } from '@/shared/services/query-keys'

/** Short-lived operational data such as balances and document lists. */
export const OPERATIONAL_STALE_TIME = 30_000

/** Slowly changing catalog and organization reference data. */
export const MASTER_DATA_STALE_TIME = 5 * 60_000

export const QUERY_GC_TIME = 15 * 60_000

/**
 * One retry for a transient failure, none for a permanent one.
 *
 * A 4xx answer (except 408 and 429) is the server's final word: repeating the
 * request cannot change it, and it multiplied every unknown-id page load into
 * extra requests before the error state appeared.
 */
function isPermanentClientFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }

  const response = (error as { response?: { status?: unknown } }).response
  const status =
    typeof response?.status === 'number' ? response.status : (error as { status?: unknown }).status

  return (
    typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
  )
}

function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return failureCount < 1 && !isPermanentClientFailure(error)
}

/**
 * True for every cached audit query, whatever its scope: scoped keys are
 * `['scoped', kind, id, resource, ...]`, unscoped ones `['unscoped', resource,
 * ...]` and public ones `['public', resource, ...]`. The resource string comes
 * from the shared `RESOURCES` vocabulary, so this stays in the shared layer
 * without importing the audit module. The `public` prefix is matched even
 * though no public audit key exists today: a future one must not silently
 * escape invalidation, and matching the resource (not the prefix) is what keeps
 * over-invalidation guarded.
 */
function isAuditQueryKey(queryKey: readonly unknown[]): boolean {
  if (queryKey[0] === SCOPED_PREFIX) {
    return queryKey[3] === RESOURCES.audit
  }
  return (
    (queryKey[0] === UNSCOPED_PREFIX || queryKey[0] === 'public') && queryKey[1] === RESOURCES.audit
  )
}

/**
 * Creates the sole application QueryClient. Feature hooks may override
 * staleTime with the named policy constants, but must not create a client.
 */
export function createQueryClient() {
  return new QueryClient({
    /**
     * Audit entries are append-only records written by every successful
     * mutation, so a cached audit list/detail is stale as soon as any mutation
     * succeeds. One central callback keeps each domain from having to remember
     * the audit invalidation. `invalidateQueries` refetches only ACTIVE audit
     * queries; inactive ones are merely marked stale, and no loop is possible
     * because audit entries are queries, never mutations.
     */
    mutationCache: new MutationCache({
      onSuccess: (_data, _variables, _onMutateResult, _mutation, context) => {
        void context.client.invalidateQueries({
          predicate: (query) => isAuditQueryKey(query.queryKey),
        })
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: OPERATIONAL_STALE_TIME,
        gcTime: QUERY_GC_TIME,
        retry: shouldRetryQuery,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
      },
      mutations: {
        retry: false,
      },
    },
  })
}

export const queryClient = createQueryClient()
