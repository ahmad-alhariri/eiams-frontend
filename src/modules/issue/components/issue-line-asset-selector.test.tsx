import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { okPageJson } from '@/test/msw/envelope'
import type { PropsWithChildren } from 'react'
import { FormProvider, useForm } from 'react-hook-form'
import { describe, expect, it, vi } from 'vitest'

import { IssueLineAssetSelector } from './issue-line-asset-selector'
import type { DocumentLinesContainer } from '@/shared/documents/schemas/document-lines.schemas'
import { createEmptyQuantityLine } from '@/shared/documents/schemas/document-lines.schemas'
import { createQueryClient } from '@/shared/services/query.client'
import { fixtureUuid } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const API_BASE_URL = '/api/v1'
const MATERIAL_ID = fixtureUuid(61)
const WAREHOUSE_ID = fixtureUuid(30)

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({
    activeScopeCacheKey: { kind: 'enterprise' } as unknown,
  }),
}))

function createHarness(
  lineOverrides: Partial<DocumentLinesContainer['lines'][number]> = {},
  queryClient?: QueryClient,
) {
  function Harness({ children }: PropsWithChildren) {
    const form = useForm<DocumentLinesContainer>({
      defaultValues: {
        lines: [
          {
            ...createEmptyQuantityLine(),
            materialId: MATERIAL_ID,
            materialNameAr: 'حاسوب مكتبي',
            materialKind: 'Asset',
            quantity: 2,
            ...lineOverrides,
          },
        ],
      },
    })
    return (
      <QueryClientProvider client={queryClient ?? createQueryClient()}>
        <FormProvider {...form}>{children}</FormProvider>
      </QueryClientProvider>
    )
  }
  return Harness
}

/** The LIVE `GET /assets` row: flat, camelCase, no nested references. */
function inStockAsset(id: string, assetNumber: string, serialNumber: string) {
  return {
    id,
    assetNumber,
    serialNumber,
    materialId: MATERIAL_ID,
    materialCode: 'IT-HW-PC-001',
    materialNameAr: 'حاسوب مكتبي',
    warehouseId: WAREHOUSE_ID,
    warehouseCode: 'WH-CENTRAL',
    warehouseName: 'المستودع المركزي',
    currentStatus: 'InStock' as const,
    activeCustodyId: null,
    holderType: null,
    holderId: null,
    acquisitionDate: '2026-08-24',
    warrantyExpiry: null,
    rowVersion: 1,
  }
}

function useTwoInStockAssetsHandler() {
  server.use(
    http.get(`${API_BASE_URL}/assets`, () =>
      okPageJson(
        [
          inStockAsset(fixtureUuid(230), 'AST-2024-C01', 'SN-PC-0001'),
          inStockAsset(fixtureUuid(231), 'AST-2024-C02', 'SN-PC-0002'),
        ],
        { page: 1, pageSize: 50, totalCount: 2, totalPages: 1 },
      ),
    ),
  )
}

/**
 * A two-page InStock result: page 1 holds C01/C02, page 2 holds the single
 * row P2-01 — more assets than one page can show, which is the whole point of
 * the server-backed pagination (the backend default of 20 rows used to
 * truncate the picker silently).
 */
function useTwoPageAssetsHandler(requestedQueries: string[]) {
  server.use(
    http.get(`${API_BASE_URL}/assets`, ({ request }) => {
      const url = new URL(request.url)
      requestedQueries.push(url.search)
      const search = url.searchParams.get('search')
      if (search === 'AST-2024-C02') {
        return okPageJson([inStockAsset(fixtureUuid(231), 'AST-2024-C02', 'SN-PC-0002')], {
          page: 1,
          pageSize: 20,
          totalCount: 1,
          totalPages: 1,
        })
      }
      if (search !== null) {
        // Any other term matches nothing: the picker must stay usable (search
        // input keeps rendering) and say so, not claim the material has no
        // assets at all.
        return okPageJson([], { page: 1, pageSize: 20, totalCount: 0, totalPages: 0 })
      }
      if (url.searchParams.get('page') === '2') {
        return okPageJson([inStockAsset(fixtureUuid(232), 'AST-2024-P2-01', 'SN-PC-0003')], {
          page: 2,
          pageSize: 20,
          totalCount: 3,
          totalPages: 2,
        })
      }
      return okPageJson(
        [
          inStockAsset(fixtureUuid(230), 'AST-2024-C01', 'SN-PC-0001'),
          inStockAsset(fixtureUuid(231), 'AST-2024-C02', 'SN-PC-0002'),
        ],
        { page: 1, pageSize: 20, totalCount: 3, totalPages: 2 },
      )
    }),
  )
}

describe('IssueLineAssetSelector (e16-t05 / D-IAR-01)', () => {
  it('lists InStock assets as selectable chips with accessible labels', async () => {
    useTwoInStockAssetsHandler()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    const chips = await screen.findAllByRole('checkbox')
    expect(chips).toHaveLength(2)
    expect(chips[0]!).toHaveAccessibleName(/AST-2024-C01/)
    expect(screen.getByText('AST-2024-C02')).toBeInTheDocument()
  })

  it('writes selected ids into the line and reports count mismatch vs quantity', async () => {
    useTwoInStockAssetsHandler()
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    await screen.findAllByRole('checkbox')
    // Quantity is 2; selecting one asset must surface the mismatch alert.
    // The counter text is split across JSX text nodes → match with a function.
    await user.click(screen.getAllByRole('checkbox')[0]!)
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'SPAN' &&
          element.textContent === 'الأصول المحددة للبند: ١ من ٢ (يجب أن يساوي المحدد الكمية)',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeInTheDocument()

    // Selecting the second satisfies the count gate.
    await user.click(screen.getAllByRole('checkbox')[1]!)
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'SPAN' &&
          element.textContent === 'الأصول المحددة للبند: ٢ من ٢ (يجب أن يساوي المحدد الكمية)',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeNull()
  })

  it('renders nothing for non-Asset lines', () => {
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness({
        materialKind: 'Consumable',
        materialNameAr: 'ورق تصوير A4',
        quantity: 3,
      }),
    })
    expect(document.querySelector('[data-slot="issue-line-asset-selector"]')).toBeNull()
  })

  it('shows an empty-state message when no InStock assets exist for the material', async () => {
    server.use(
      http.get(`${API_BASE_URL}/assets`, () =>
        okPageJson([], { page: 1, pageSize: 50, totalCount: 0, totalPages: 0 }),
      ),
    )
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })
    expect(
      await screen.findByText('لا توجد أصول متاحة لهذه المادة في المستودع.'),
    ).toBeInTheDocument()
  })

  it('shows the count-mismatch alert when the asset list is empty but quantity is positive', async () => {
    server.use(
      http.get(`${API_BASE_URL}/assets`, () =>
        okPageJson([], { page: 1, pageSize: 50, totalCount: 0, totalPages: 0 }),
      ),
    )
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })
    expect(
      await screen.findByText('لا توجد أصول متاحة لهذه المادة في المستودع.'),
    ).toBeInTheDocument()
    // Quantity is 2 and nothing is selected: the page gate blocks saving, so
    // the selector must explain why even though there is nothing to pick.
    expect(screen.getByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeInTheDocument()
  })

  it('shows no count-mismatch alert on an empty list when the counts match', async () => {
    server.use(
      http.get(`${API_BASE_URL}/assets`, () =>
        okPageJson([], { page: 1, pageSize: 50, totalCount: 0, totalPages: 0 }),
      ),
    )
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness({ assetIds: [fixtureUuid(230), fixtureUuid(231)] }),
    })
    expect(
      await screen.findByText('لا توجد أصول متاحة لهذه المادة في المستودع.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeNull()
  })

  it('shows no count-mismatch alert when quantity is zero', async () => {
    server.use(
      http.get(`${API_BASE_URL}/assets`, () =>
        okPageJson([], { page: 1, pageSize: 50, totalCount: 0, totalPages: 0 }),
      ),
    )
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness({ quantity: 0, assetIds: [fixtureUuid(230)] }),
    })
    expect(
      await screen.findByText('لا توجد أصول متاحة لهذه المادة في المستودع.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeNull()
  })

  it('fetches the second page on التالي and renders its assets as selectable chips', async () => {
    const requestedQueries: string[] = []
    useTwoPageAssetsHandler(requestedQueries)
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    await screen.findAllByRole('checkbox')
    expect(screen.getByText('صفحة ١ من ٢')).toBeInTheDocument()
    // التالي is enabled on page 1 of 2; السابق is not.
    expect(screen.getByRole('button', { name: 'التالي' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'السابق' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'التالي' }))
    const pageTwoChip = await screen.findByRole('checkbox', { name: /AST-2024-P2-01/ })
    expect(screen.getByText('صفحة ٢ من ٢')).toBeInTheDocument()
    await waitFor(() => expect(requestedQueries.some((q) => q.includes('page=2'))).toBe(true))

    // A page-2 asset is selectable like any other.
    await user.click(pageTwoChip)
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'SPAN' &&
          element.textContent === 'الأصول المحددة للبند: ١ من ٢ (يجب أن يساوي المحدد الكمية)',
      ),
    ).toBeInTheDocument()
  })

  it('keeps selections while paging away and back', async () => {
    const requestedQueries: string[] = []
    useTwoPageAssetsHandler(requestedQueries)
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    await user.click(await screen.findByRole('checkbox', { name: /AST-2024-C01/ }))
    await user.click(screen.getByRole('button', { name: 'التالي' }))
    // Away on page 2: the selection count must not be lost with the page.
    await screen.findByRole('checkbox', { name: /AST-2024-P2-01/ })
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'SPAN' &&
          element.textContent === 'الأصول المحددة للبند: ١ من ٢ (يجب أن يساوي المحدد الكمية)',
      ),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'السابق' }))
    // Back on page 1: C01 must still be checked.
    expect(await screen.findByRole('checkbox', { name: /AST-2024-C01/ })).toBeChecked()
  })

  it('sends the search term and restarts from page 1 when the search changes', async () => {
    const requestedQueries: string[] = []
    useTwoPageAssetsHandler(requestedQueries)
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    await screen.findAllByRole('checkbox')
    await user.click(screen.getByRole('button', { name: 'التالي' }))
    await screen.findByRole('checkbox', { name: /AST-2024-P2-01/ })

    await user.type(
      screen.getByLabelText('البحث في الأصول برقم الأصل أو الرقم التسلسلي'),
      'AST-2024-C02',
    )
    // The debounced search fires against page 1 — not the page the user was
    // on — and the filtered single-row result renders.
    await waitFor(() =>
      expect(
        requestedQueries.some((q) => q.includes('search=AST-2024-C02') && q.includes('page=1')),
      ).toBe(true),
    )
    expect(await screen.findByRole('checkbox', { name: /AST-2024-C02/ })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /AST-2024-P2-01/ })).toBeNull()
  })

  it('keeps the search input usable on zero matches and recovers when the term is cleared', async () => {
    const requestedQueries: string[] = []
    useTwoPageAssetsHandler(requestedQueries)
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(),
    })

    await screen.findAllByRole('checkbox')
    const searchInput = screen.getByLabelText('البحث في الأصول برقم الأصل أو الرقم التسلسلي')

    await user.type(searchInput, 'ZZZ')
    // Zero matches: a no-match fact, NOT "this material has no assets" — and
    // the input must stay mounted (it is the hook state's only setter).
    expect(
      await screen.findByText('لا توجد أصول مطابقة للبحث الحالي في هذه المادة.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveValue('ZZZ')

    await user.clear(searchInput)
    expect(await screen.findByRole('checkbox', { name: /AST-2024-C01/ })).toBeInTheDocument()
    expect(screen.queryByText('لا توجد أصول مطابقة للبحث الحالي في هذه المادة.')).toBeNull()
  })

  it('keeps the failed read distinguishable from an empty one, with a working retry', async () => {
    let assetRequests = 0
    let shouldFail = true
    server.use(
      http.get(`${API_BASE_URL}/assets`, () => {
        assetRequests += 1
        if (shouldFail) {
          return new HttpResponse(null, { status: 500 })
        }
        return okPageJson([inStockAsset(fixtureUuid(230), 'AST-2024-C01', 'SN-PC-0001')], {
          page: 1,
          pageSize: 20,
          totalCount: 1,
          totalPages: 1,
        })
      }),
    )
    const user = userEvent.setup()
    render(<IssueLineAssetSelector index={0} warehouseId={WAREHOUSE_ID} />, {
      wrapper: createHarness(
        {},
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      ),
    })

    expect(await screen.findByText('تعذّر تحميل الأصول المتاحة')).toBeInTheDocument()
    // No chip may be offered from a list that never arrived.
    expect(screen.queryByRole('checkbox')).toBeNull()
    // The failed read is its own message: no duplicate count-mismatch alert.
    expect(screen.queryByText(/يجب أن يساوي عدد الأصول المحددة الكمية/)).toBeNull()

    shouldFail = false
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('checkbox', { name: /AST-2024-C01/ })).toBeInTheDocument()
    expect(screen.queryByText('تعذّر تحميل الأصول المتاحة')).toBeNull()
    expect(assetRequests).toBe(2)
  })
})
