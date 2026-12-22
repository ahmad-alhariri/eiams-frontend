import { QueryObserver } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import {
  MASTER_DATA_STALE_TIME,
  OPERATIONAL_STALE_TIME,
  QUERY_GC_TIME,
  createQueryClient,
} from '@/shared/services/query.client'
import { queryKeys, RESOURCES } from '@/shared/services/query-keys'

const ACTIVE_SCOPE = { kind: 'enterprise' } as const

function runMutation(
  client: ReturnType<typeof createQueryClient>,
  mutationFn: () => Promise<unknown>,
) {
  return client.getMutationCache().build(client, { mutationFn, retry: false }).execute(undefined)
}

describe('TanStack Query policies', () => {
  it('uses a short default freshness window for operational data', () => {
    const client = createQueryClient()
    const options = client.getDefaultOptions()

    expect(OPERATIONAL_STALE_TIME).toBe(30_000)
    expect(options.queries?.staleTime).toBe(OPERATIONAL_STALE_TIME)
    expect(options.queries?.gcTime).toBe(QUERY_GC_TIME)
    expect(options.queries?.retry).toBeTypeOf('function')
    expect(options.queries?.refetchOnWindowFocus).toBe(false)
    expect(options.queries?.refetchOnReconnect).toBe(true)
  })

  it('retries a transient failure once but never a permanent 4xx', async () => {
    async function attemptsFor(failure: unknown): Promise<number> {
      const client = createQueryClient()
      let attempts = 0

      await expect(
        client.fetchQuery({
          queryKey: ['retry-policy'],
          retryDelay: 0,
          queryFn: () => {
            attempts += 1
            return Promise.reject(failure)
          },
        }),
      ).rejects.toBeTruthy()

      return attempts
    }

    function httpFailure(status: number) {
      return Object.assign(new Error(`HTTP ${status}`), { response: { status } })
    }

    // Permanent: the server's answer will not change, so one attempt only.
    expect(await attemptsFor(httpFailure(404))).toBe(1)
    expect(await attemptsFor(httpFailure(422))).toBe(1)
    // Still retried: network failure, timeout, throttling and server errors.
    expect(await attemptsFor(new Error('Network Error'))).toBe(2)
    expect(await attemptsFor(httpFailure(408))).toBe(2)
    expect(await attemptsFor(httpFailure(429))).toBe(2)
    expect(await attemptsFor(httpFailure(500))).toBe(2)
  })

  it('exports the longer master-data policy without creating a second client', () => {
    const client = createQueryClient()

    expect(MASTER_DATA_STALE_TIME).toBe(300_000)
    expect(MASTER_DATA_STALE_TIME).toBeGreaterThan(OPERATIONAL_STALE_TIME)
    expect(client.getDefaultOptions().mutations?.retry).toBe(false)
  })
})

describe('audit cache invalidation after mutations', () => {
  it('invalidates every cached audit query after a successful mutation', async () => {
    const client = createQueryClient()
    const auditListKey = queryKeys.scoped(ACTIVE_SCOPE, RESOURCES.audit, 'logs', { page: 1 })
    const auditDetailKey = queryKeys.unscoped(RESOURCES.audit, 'logs', 'audit-1')
    // No public audit key exists today; the key space is covered anyway so a
    // future one cannot silently escape invalidation.
    const publicAuditKey = queryKeys.public(RESOURCES.audit, 'summary')
    const catalogKey = queryKeys.scoped(ACTIVE_SCOPE, RESOURCES.catalog, 'materials')
    const publicCatalogKey = queryKeys.public(RESOURCES.catalog, 'domains')

    client.setQueryData(auditListKey, { items: [] })
    client.setQueryData(auditDetailKey, { id: 'audit-1' })
    client.setQueryData(publicAuditKey, { total: 0 })
    client.setQueryData(catalogKey, { items: [] })
    client.setQueryData(publicCatalogKey, { items: [] })

    const invalidate = vi.spyOn(client, 'invalidateQueries')

    await runMutation(client, () => Promise.resolve('posted'))

    // The spy makes this test fail if the central `MutationCache` hook is
    // removed, even while the cache-state assertions below could still pass.
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(client.getQueryState(auditListKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(auditDetailKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(publicAuditKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(catalogKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(publicCatalogKey)?.isInvalidated).toBe(false)
  })

  it('refetches an active audit list after a successful mutation', async () => {
    const client = createQueryClient()
    const auditListKey = queryKeys.scoped(ACTIVE_SCOPE, RESOURCES.audit, 'logs', {})
    const queryFn = vi.fn(async () => ({ items: [] }))
    const observer = new QueryObserver(client, { queryKey: auditListKey, queryFn })
    const unsubscribe = observer.subscribe(() => undefined)

    try {
      await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(1))

      await runMutation(client, () => Promise.resolve())

      await vi.waitFor(() => expect(queryFn).toHaveBeenCalledTimes(2))
    } finally {
      unsubscribe()
    }
  })

  it('does not invalidate audit queries when a mutation fails', async () => {
    const client = createQueryClient()
    const auditListKey = queryKeys.scoped(ACTIVE_SCOPE, RESOURCES.audit, 'logs', {})
    client.setQueryData(auditListKey, { items: [] })
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    // Control: the spy must observe the SUCCESS path in this very test. Without
    // it, removing the `MutationCache` hook would leave the "not called"
    // assertion below vacuously true instead of turning this test red.
    await runMutation(client, () => Promise.resolve())
    expect(invalidate).toHaveBeenCalledTimes(1)
    invalidate.mockClear()

    const untouchedKey = queryKeys.unscoped(RESOURCES.audit, 'logs', 'audit-untouched')
    client.setQueryData(untouchedKey, { id: 'audit-untouched' })

    await expect(
      runMutation(client, () => Promise.reject(new Error('mutation rejected'))),
    ).rejects.toThrow('mutation rejected')

    expect(invalidate).not.toHaveBeenCalled()
    expect(client.getQueryState(untouchedKey)?.isInvalidated).toBe(false)
  })
})
