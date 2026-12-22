import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { describe, expect, it, vi } from 'vitest'

import MaterialsListPage from '@/modules/catalog/pages/materials-list-page'
import type { Material, MaterialFamily } from '@/modules/catalog/types/catalog.types'
import { okPageJson } from '@/test/msw/envelope'
import { fixtureUuid } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

/**
 * FQ05 probe — material search vs. server pagination.
 *
 * The live backend DOES bind search: `GetMaterialsController` takes
 * `[FromQuery] string? search` and `GetMaterialsQueryHandler` filters
 * `UPPER(NameAr)`/`UPPER(Code)` LIKE %term% (trimmed; blank = no filter),
 * orders by `Code` then `Id`, and only then pages. The frontend wire type
 * (`ListMaterialsQuery.search`) and `catalog.service` already send it.
 *
 * `MaterialsListPage` instead claims no server search exists and filters only
 * the loaded page client-side. With the default page size of 10, a material
 * sorting to row 12 can never be found by typing its name: it is not on the
 * loaded page, and no request carrying `search` is ever issued.
 *
 * This probe renders the real page (real service, real query hooks — only the
 * auth scope/permission hooks are stubbed, as in `materials-list-page.test.tsx`)
 * against an inline MSW handler that replays the handler semantics above over
 * a 12-row catalogue. It is RED against the current page: the typing step
 * records no `search` request and the target never appears. The fix makes it
 * green without changing this file.
 */

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({ has: () => false }),
}))

const API_BASE_URL = '/api/v1'

/** The Arabic name fragment typed into the search box. Matches only the target. */
const TARGET_SEARCH = 'طابعة ليزر'

interface MaterialsRequest {
  page: string | null
  pageSize: string | null
  search: string | null
}

function makeMaterial(overrides: Partial<Material> = {}): Material {
  return {
    id: fixtureUuid(60),
    familyId: fixtureUuid(22),
    nameAr: 'حاسوب مكتبي',
    nameEn: null,
    code: 'IT-HW-PC-001',
    materialKind: 'Consumable',
    trackingType: 'Quantity',
    hasExpiry: false,
    requiresAssetNumber: false,
    catalogVersion: 2,
    attributes: null,
    status: 'Active',
    materialDomainId: fixtureUuid(20),
    materialDomainName: 'تقنية المعلومات',
    baseUnitId: fixtureUuid(23),
    baseUnitSymbol: 'EA',
    ...overrides,
  }
}

function makeFamily(): MaterialFamily {
  return {
    id: fixtureUuid(22),
    categoryId: fixtureUuid(21),
    name: 'الحواسيب',
    code: 'IT-HW-PC',
    status: 'Active',
  }
}

/**
 * Inline MSW replay of `GetMaterialsQueryHandler`: `search` (trimmed,
 * case-insensitive contains on `nameAr` OR `code`, blank = no filter),
 * `familyId`/`status` exact matches, order by code then id, THEN page.
 * Every materials request is recorded so the test can prove the page issued
 * a real search request instead of filtering the loaded page locally.
 */
function registerMaterialsHandler(
  catalogue: readonly Material[],
  requests: MaterialsRequest[],
): void {
  server.use(
    http.get(`${API_BASE_URL}/catalog/materials`, ({ request }) => {
      const url = new URL(request.url)
      const page = Number(url.searchParams.get('page') ?? '1')
      const pageSize = Number(url.searchParams.get('pageSize') ?? '20')
      const searchParam = url.searchParams.get('search')
      const familyId = url.searchParams.get('familyId')
      const status = url.searchParams.get('status')
      requests.push({
        page: url.searchParams.get('page'),
        pageSize: url.searchParams.get('pageSize'),
        search: searchParam,
      })

      const term = searchParam?.trim().toUpperCase() ?? ''
      const filtered = [...catalogue]
        .sort((a, b) => a.code.localeCompare(b.code) || a.id.localeCompare(b.id))
        .filter(
          (material) =>
            (familyId === null || material.familyId === familyId) &&
            (status === null || material.status === status) &&
            (term === '' ||
              material.nameAr.toUpperCase().includes(term) ||
              material.code.toUpperCase().includes(term)),
        )
      const start = (page - 1) * pageSize

      return okPageJson(filtered.slice(start, start + pageSize), {
        page,
        pageSize,
        totalCount: filtered.length,
        totalPages: Math.ceil(filtered.length / pageSize),
      })
    }),
    http.get(`${API_BASE_URL}/catalog/families`, () => okPageJson([makeFamily()])),
    http.get(`${API_BASE_URL}/catalog/units-of-measure`, () => okPageJson([])),
  )
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

describe('MaterialsListPage server search over pagination (FQ05 probe)', () => {
  it('finds a material outside the first default page by Arabic name, and clearing restores the first page', async () => {
    const user = userEvent.setup()
    // 11 fillers sort to rows 1-11 by code; the target (`MAT-012`) is row 12,
    // i.e. outside the first default page (pageSize 10). The catalogue is
    // handed over out of order so the handler's code/id ordering is exercised.
    const fillers = Array.from({ length: 11 }, (_, index) =>
      makeMaterial({
        id: fixtureUuid(100 + index),
        code: `MAT-${String(index + 1).padStart(3, '0')}`,
        nameAr: `مادة تعبئة ${String(index + 1).padStart(2, '0')}`,
      }),
    )
    const target = makeMaterial({
      id: fixtureUuid(200),
      code: 'MAT-012',
      nameAr: 'طابعة ليزر مميزة',
    })
    const requests: MaterialsRequest[] = []
    registerMaterialsHandler([target, ...[...fillers].reverse()], requests)

    render(<MaterialsListPage />, { wrapper: createWrapper() })

    // First default page: row 1 visible, the row-12 target is not loaded.
    expect(await screen.findByText('مادة تعبئة 01')).toBeInTheDocument()
    expect(requests[0]).toEqual({ page: '1', pageSize: '10', search: null })
    expect(screen.queryByText(target.nameAr)).not.toBeInTheDocument()

    // Typing the Arabic name must issue a real `search` request (page reset
    // to 1) and surface the target that the first page never contained.
    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), TARGET_SEARCH)
    await waitFor(
      () =>
        expect(requests).toContainEqual(
          expect.objectContaining({ search: TARGET_SEARCH, page: '1' }),
        ),
      { timeout: 3000 },
    )
    expect(await screen.findByText(target.nameAr, {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.queryByText('مادة تعبئة 01')).not.toBeInTheDocument()

    // Clearing the search restores the paginated first page: a follow-up
    // request without the term, row 1 back, target gone again.
    const requestsBeforeClear = requests.length
    await user.click(screen.getByRole('button', { name: 'مسح البحث' }))
    await waitFor(() => {
      expect(screen.getByText('مادة تعبئة 01')).toBeInTheDocument()
      expect(
        requests
          .slice(requestsBeforeClear)
          .some((request) => request.search === null || request.search === ''),
      ).toBe(true)
    })
    expect(screen.queryByText(target.nameAr)).not.toBeInTheDocument()
  })
})
