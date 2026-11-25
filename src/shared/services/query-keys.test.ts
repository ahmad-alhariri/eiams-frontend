import { describe, expect, it } from 'vitest'

import { createQueryClient } from '@/shared/services/query.client'
import {
  clearScopedQueries,
  invalidateScopedQueries,
  keepPreviousDataInSameScope,
  keepPreviousDataOnlyForPageChange,
  queryKeys,
  removeScopedQueries,
} from '@/shared/services/query-keys'

describe('query-key conventions', () => {
  it('keeps public and scoped data in distinct deterministic namespaces', () => {
    expect(queryKeys.public('catalog', 'materials')).toEqual(['public', 'catalog', 'materials'])
    expect(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances')).toEqual([
      'scoped',
      'warehouse',
      'wh-1',
      'balances',
    ])
  })

  it('invalidates one scope and removes all protected scoped data', async () => {
    const client = createQueryClient()
    const site = { kind: 'site', id: 'site-1' } as const
    client.setQueryData(queryKeys.scoped(site, 'documents'), ['site document'])
    client.setQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'documents'), [
      'warehouse document',
    ])
    client.setQueryData(queryKeys.public('catalog'), ['material'])

    await invalidateScopedQueries(client, site)
    expect(client.getQueryState(queryKeys.scoped(site, 'documents'))?.isInvalidated).toBe(true)
    expect(
      client.getQueryState(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'documents'))
        ?.isInvalidated,
    ).toBe(false)

    removeScopedQueries(client)
    expect(client.getQueryData(queryKeys.scoped(site, 'documents'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.public('catalog'))).toEqual(['material'])
  })

  it('unscoped namespace key formats correctly and stays separate from public', () => {
    expect(queryKeys.unscoped('catalog', 'materials')).toEqual(['unscoped', 'catalog', 'materials'])
    expect(queryKeys.unscoped('catalog')).toEqual(['unscoped', 'catalog'])
  })

  it('removeScopedQueries / clearScopedQueries evict only scoped, not unscoped or public', async () => {
    const client = createQueryClient()
    client.setQueryData(queryKeys.unscoped('catalog'), ['unscoped data'])
    client.setQueryData(queryKeys.public('catalog'), ['public data'])
    client.setQueryData(queryKeys.scoped({ kind: 'site', id: 's1' }, 'catalog'), ['scoped'])
    removeScopedQueries(client)
    expect(client.getQueryData(queryKeys.unscoped('catalog'))).toEqual(['unscoped data'])
    expect(client.getQueryData(queryKeys.public('catalog'))).toEqual(['public data'])
    expect(
      client.getQueryData(queryKeys.scoped({ kind: 'site', id: 's1' }, 'catalog')),
    ).toBeUndefined()
  })

  it('cancels and removes every scoped query while retaining public data', async () => {
    const client = createQueryClient()
    client.setQueryData(queryKeys.scoped({ kind: 'site', id: 'site-1' }, 'documents'), ['draft'])
    client.setQueryData(queryKeys.public('catalog'), ['material'])

    await clearScopedQueries(client)

    expect(
      client.getQueryData(queryKeys.scoped({ kind: 'site', id: 'site-1' }, 'documents')),
    ).toBeUndefined()
    expect(client.getQueryData(queryKeys.public('catalog'))).toEqual(['material'])
  })

  it('keeps the previous rows only while the active scope is unchanged', () => {
    const site = { kind: 'site', id: 'site-1' } as const
    const otherSite = { kind: 'site', id: 'site-2' } as const
    const keepWithinSite = keepPreviousDataInSameScope(site)
    const previousRows = ['page 2 row']

    expect(
      keepWithinSite(previousRows, {
        queryKey: queryKeys.scoped(site, 'documents', { page: 1 }),
      }),
    ).toEqual(previousRows)
    expect(
      keepWithinSite(previousRows, {
        queryKey: queryKeys.scoped(otherSite, 'documents', { page: 1 }),
      }),
    ).toBeUndefined()
    expect(
      keepWithinSite(previousRows, {
        queryKey: queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'documents', { page: 1 }),
      }),
    ).toBeUndefined()
    expect(
      keepWithinSite(previousRows, { queryKey: queryKeys.public('documents') }),
    ).toBeUndefined()
    expect(keepWithinSite(previousRows, undefined)).toBeUndefined()
    expect(keepPreviousDataInSameScope(undefined)(previousRows, undefined)).toBeUndefined()
  })

  it('keeps page rows only when every query identity field except page is equal', () => {
    const site = { kind: 'site', id: 'site-1' } as const
    const otherSite = { kind: 'site', id: 'site-2' } as const
    const rows = ['row from page 1']
    const currentKey = queryKeys.scoped(site, 'catalog', 'materials', {
      page: 2,
      pageSize: 20,
      search: 'laptop',
      status: 'Active',
      includeArchived: false,
    })
    const keepPage = keepPreviousDataOnlyForPageChange(site, true, currentKey, 5)
    const priorKey = queryKeys.scoped(site, 'catalog', 'materials', {
      page: 1,
      pageSize: 20,
      search: 'laptop',
      status: 'Active',
      includeArchived: false,
    })

    expect(keepPage(rows, { queryKey: priorKey })).toBe(rows)
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(site, 'catalog', 'materials', {
          page: 1,
          pageSize: 20,
          search: 'laptop',
          status: 'Active',
          includeArchived: true,
        }),
      }),
    ).toBeUndefined()
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(site, 'catalog', 'materials', {
          page: 1,
          pageSize: 50,
          search: 'laptop',
          status: 'Active',
          includeArchived: false,
        }),
      }),
    ).toBeUndefined()
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(site, 'catalog', 'materials', {
          page: 1,
          pageSize: 20,
          search: 'desktop',
          status: 'Active',
          includeArchived: false,
        }),
      }),
    ).toBeUndefined()
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(otherSite, 'catalog', 'materials', {
          page: 1,
          pageSize: 20,
          search: 'laptop',
          status: 'Active',
          includeArchived: false,
        }),
      }),
    ).toBeUndefined()
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(site, 'inventory', 'materials', {
          page: 1,
          pageSize: 20,
          search: 'laptop',
          status: 'Active',
          includeArchived: false,
        }),
      }),
    ).toBeUndefined()

    const conversionKey = queryKeys.scoped(
      site,
      'catalog',
      'materials',
      'material-2',
      'unitConversions',
      { page: 3, pageSize: 20, includeArchived: false },
      'singlePage',
    )
    const keepConversions = keepPreviousDataOnlyForPageChange(site, true, conversionKey, 7)
    expect(
      keepConversions(rows, {
        queryKey: queryKeys.scoped(
          site,
          'catalog',
          'materials',
          'material-2',
          'unitConversions',
          { page: 2, pageSize: 20, includeArchived: false },
          'singlePage',
        ),
      }),
    ).toBe(rows)
    expect(
      keepConversions(rows, {
        queryKey: queryKeys.scoped(
          site,
          'catalog',
          'materials',
          'material-1',
          'unitConversions',
          { page: 2, pageSize: 20, includeArchived: false },
          'singlePage',
        ),
      }),
    ).toBeUndefined()
    expect(
      keepConversions(rows, {
        queryKey: queryKeys.scoped(
          site,
          'catalog',
          'materials',
          'material-2',
          'unitConversions',
          { page: 2, pageSize: 20, includeArchived: true },
          'singlePage',
        ),
      }),
    ).toBeUndefined()
    expect(
      keepConversions(rows, {
        queryKey: queryKeys.scoped(
          site,
          'catalog',
          'materials',
          'material-2',
          'unitConversions',
          { page: 2, pageSize: 20, includeArchived: false },
          'allPages',
        ),
      }),
    ).toBeUndefined()
    expect(
      keepPreviousDataOnlyForPageChange(
        undefined,
        true,
        currentKey,
        5,
      )(rows, {
        queryKey: priorKey,
      }),
    ).toBeUndefined()
    expect(
      keepPreviousDataOnlyForPageChange(
        site,
        false,
        currentKey,
        5,
      )(rows, {
        queryKey: priorKey,
      }),
    ).toBeUndefined()
    expect(
      keepPreviousDataOnlyForPageChange(
        site,
        true,
        currentKey,
        5,
        false,
      )(rows, {
        queryKey: priorKey,
      }),
    ).toBeUndefined()
    expect(
      keepPage(rows, {
        queryKey: queryKeys.scoped(site, 'catalog', 'materials', { page: 1 }),
      }),
    ).toBeUndefined()
  })
})
