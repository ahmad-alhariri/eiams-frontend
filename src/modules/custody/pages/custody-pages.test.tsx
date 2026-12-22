import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { errJson, okPageJson } from '@/test/msw/envelope'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import ActiveCustodyListPage from './active-custody-list-page'
import CustodyDetailPage from './custody-detail-page'
import type { Custody } from '@/modules/custody/types/custody.types'
import { server } from '@/test/msw/server'
import { createQueryClient } from '@/shared/services/query.client'

const API_BASE_URL = '/api/v1'
const ASSET_ID = '77777777-7777-4777-8777-777777777777'
const CUSTODY_ID = '44444444-4444-4444-8444-444444444444'

vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (permission: string) => permission === 'asset.view' || permission === 'custody.assign',
  }),
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({
    activeScopeCacheKey: { kind: 'enterprise' } as unknown,
  }),
}))

/** The LIVE `GET /custodies` row: flat, camelCase, no nested holder object. */
const custodyRow: Custody = {
  subjectType: 'Asset',
  subjectId: ASSET_ID,
  custodyId: CUSTODY_ID,
  materialId: '22222222-2222-4222-8222-222222222222',
  materialNameAr: 'حاسوب مكتبي',
  materialNameEn: null,
  materialCode: 'IT-HW-PC-001',
  materialKind: 'Asset',
  trackingType: 'Serial',
  serialNumber: 'SN-PC-0001',
  assetNumber: 'AST-2023-C099',
  warehouseId: '33333333-3333-4333-8333-333333333333',
  warehouseName: 'المستودع المركزي',
  holderType: 'OrganizationalUnit',
  holderId: '55555555-5555-4555-8555-555555555555',
  holderDisplayName: 'مديرية النقل والحراسة',
  custodyKind: 'Operational',
  issuedQuantity: 1,
  activeQuantity: 1,
  returnedQuantity: 0,
  issueDocumentId: '66666666-6666-4666-8666-666666666666',
  systemReferenceNumber: 'ISSUE-2026-0001',
  status: 'Active',
  fromUtc: '2026-08-01T08:00:00.000Z',
  toUtc: null,
  rowVersion: 1,
}

/** FQ17: an asset whose current warehouse is null serves null warehouse fields. */
const warehouselessRow: Custody = {
  ...custodyRow,
  warehouseId: null,
  warehouseName: null,
}

/** The serial-tracked durable row: its status vocabulary is Issued/Returned/Disposed. */
const issuedTrackedUnitRow: Custody = {
  ...custodyRow,
  subjectType: 'TrackedUnit',
  custodyId: '44444444-4444-4444-8444-444444444445',
  materialKind: 'Durable',
  trackingType: 'Serial',
  assetNumber: null,
  serialNumber: 'SN-DUR-0007',
  holderDisplayName: 'مديرية الصيانة',
  status: 'Issued',
}

/** The quantity-tracked durable row: its status vocabulary is Active/FullyReturned. */
const materialQuantityRow: Custody = {
  ...custodyRow,
  subjectType: 'MaterialQuantity',
  custodyId: '44444444-4444-4444-8444-444444444446',
  materialNameAr: 'ورق تصوير',
  materialCode: 'OF-PAP-001',
  materialKind: 'Durable',
  trackingType: 'Quantity',
  assetNumber: null,
  serialNumber: null,
  issuedQuantity: 5,
  activeQuantity: 3,
  returnedQuantity: 2,
  status: 'FullyReturned',
}

/** A quantity-tracked durable still holding stock, so transfer is allowed. */
const activeMaterialQuantityRow: Custody = {
  ...materialQuantityRow,
  status: 'Active',
}

/** A returned serial-tracked durable: its holder can no longer be transferred. */
const returnedTrackedUnitRow: Custody = {
  ...issuedTrackedUnitRow,
  status: 'Returned',
}

/**
 * The live `GET /custodies` honours `status` and `subjectType`; the fixtures
 * carry the subject-dependent status values, so an unpinned request keeps
 * every row.
 */
function filterByRequest(rows: readonly Custody[], request: Request): Custody[] {
  const params = new URL(request.url).searchParams
  const requestedStatus = params.get('status')
  const requestedSubjectType = params.get('subjectType')
  return rows.filter(
    (row) =>
      (requestedStatus === null || row.status === requestedStatus) &&
      (requestedSubjectType === null || row.subjectType === requestedSubjectType),
  )
}

function useCustodyHandlers(rows: readonly Custody[] = [custodyRow]) {
  server.use(
    http.get(`${API_BASE_URL}/custodies`, ({ request }) => {
      const data = filterByRequest(rows, request)
      return okPageJson(data, {
        page: 1,
        pageSize: 20,
        totalCount: data.length,
        totalPages: data.length === 0 ? 0 : 1,
      })
    }),
  )
}

function createWrapper(initialEntry: string, client: QueryClient = createQueryClient()) {
  return function Wrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={[initialEntry]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path="/assets/:assetId" element={children} />
            <Route path="/custody/:custodyId" element={children} />
            <Route path="/custody/register" element={children} />
            <Route path="*" element={children} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )
  }
}

describe('Active custody list + detail', () => {
  it('lists custody rows with the live holder, kind and status', async () => {
    useCustodyHandlers()
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    expect(await screen.findByRole('link', { name: /AST-2023-C099/ })).toBeInTheDocument()
    expect(screen.getByText(/مديرية النقل والحراسة/)).toBeInTheDocument()
    // formatCustodyHolder: resolved name as label, Arabic type as secondary,
    // and the full holder id only in the titled outer span.
    const holderSecondary = screen.getByText('وحدة تنظيمية')
    expect(holderSecondary.parentElement).toHaveAttribute('title', custodyRow.holderId)
    expect(document.body.textContent).not.toContain(custodyRow.holderId)
    expect(document.body.textContent).not.toContain('OrganizationalUnit:')
    expect(screen.getByText('حفظ تشغيلي')).toBeInTheDocument()
    // The status shows in the row badge.
    expect(screen.getAllByText('نشطة').length).toBeGreaterThan(0)
    // The subject cell is itself the single detail link; there is no separate
    // action column any more.
    expect(screen.getByRole('link', { name: /AST-2023-C099/ })).toHaveAttribute(
      'href',
      expect.stringContaining('/custody/'),
    )
  })

  it('sends the live list filters and no unsupported search box', async () => {
    let requestedParams: URLSearchParams | undefined
    server.use(
      http.get(`${API_BASE_URL}/custodies`, ({ request }) => {
        requestedParams = new URL(request.url).searchParams
        return okPageJson([custodyRow], { page: 1, pageSize: 20, totalCount: 1, totalPages: 1 })
      }),
    )
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    await screen.findByRole('link', { name: /AST-2023-C099/ })
    // Neither filter is pinned: the list shows every subject kind and every
    // status, because the status vocabulary is subject-dependent.
    expect(requestedParams?.has('subjectType')).toBe(false)
    expect(requestedParams?.has('status')).toBe(false)
    expect(requestedParams?.get('page')).toBe('1')
    expect(requestedParams?.has('search')).toBe(false)
    // The server ignores `search` on /custodies, so no search affordance is
    // offered at all.
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('narrows the list to one subject type through the select', async () => {
    const requestedParams: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/custodies`, ({ request }) => {
        requestedParams.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([custodyRow], { page: 1, pageSize: 20, totalCount: 1, totalPages: 1 })
      }),
    )
    const user = userEvent.setup()
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    await screen.findByRole('link', { name: /AST-2023-C099/ })
    await user.click(screen.getByLabelText('تصفية حسب نوع الموضوع'))
    await user.click(await screen.findByRole('option', { name: 'معمرة بالتسلسل' }))

    await waitFor(() =>
      expect(requestedParams).toContainEqual(
        expect.objectContaining({ subjectType: 'TrackedUnit', page: '1' }),
      ),
    )
  })

  it('identifies an Asset, a TrackedUnit and a MaterialQuantity subject per row', async () => {
    server.use(
      http.get(`${API_BASE_URL}/custodies`, () =>
        okPageJson([custodyRow, issuedTrackedUnitRow, materialQuantityRow], {
          page: 1,
          pageSize: 20,
          totalCount: 3,
          totalPages: 1,
        }),
      ),
    )

    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    // Asset -> asset number.
    expect(await screen.findByText('أصل ثابت')).toBeInTheDocument()
    // Single subject link; the table no longer repeats the asset number in a
    // second detail-action cell.
    expect(screen.getAllByText('AST-2023-C099')).toHaveLength(1)
    // TrackedUnit -> serial number.
    expect(screen.getByText('معمرة بالتسلسل')).toBeInTheDocument()
    expect(screen.getByText('SN-DUR-0007')).toBeInTheDocument()
    // MaterialQuantity -> material name plus the quantity still in custody.
    expect(screen.getByText('معمرة بكمية')).toBeInTheDocument()
    expect(screen.getByText('ورق تصوير')).toBeInTheDocument()
    expect(screen.getByText('المتبقي في العهدة: ٣')).toBeInTheDocument()
    expect(screen.getByText('مرتجعة بالكامل')).toBeInTheDocument()
    // Every row links to ITS OWN custody id, so no row sends the operator to a
    // page that cannot resolve it.
    expect(screen.getByRole('link', { name: 'AST-2023-C099' })).toHaveAttribute(
      'href',
      `/custody/${custodyRow.custodyId}`,
    )
    expect(screen.getByRole('link', { name: 'SN-DUR-0007' })).toHaveAttribute(
      'href',
      `/custody/${issuedTrackedUnitRow.custodyId}`,
    )
    expect(screen.getByRole('link', { name: 'ورق تصوير' })).toHaveAttribute(
      'href',
      `/custody/${materialQuantityRow.custodyId}`,
    )
  })

  // FQ17: the list serves warehouseless asset rows to enterprise actors only,
  // with null warehouse fields; the table must show the Arabic placeholder and
  // never the raw null.
  it('renders the Arabic warehouse fallback for a custody whose asset has no warehouse', async () => {
    useCustodyHandlers([warehouselessRow])
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    expect(await screen.findByRole('link', { name: /AST-2023-C099/ })).toBeInTheDocument()
    expect(screen.getByText('غير محدد')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('null')
  })

  it('states that the rows are custody and links the stock balances screen', async () => {
    useCustodyHandlers()
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    expect(await screen.findByText(/رصيد مخزون/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'أرصدة المخزون' })).toHaveAttribute(
      'href',
      '/inventory/balances',
    )
  })

  it('sends no status by default, so an Issued serial-tracked row is listed', async () => {
    const requestedParams: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/custodies`, ({ request }) => {
        requestedParams.push(Object.fromEntries(new URL(request.url).searchParams))
        const rows = filterByRequest([custodyRow, issuedTrackedUnitRow], request)
        return okPageJson(rows, {
          page: 1,
          pageSize: 20,
          totalCount: rows.length,
          totalPages: rows.length === 0 ? 0 : 1,
        })
      }),
    )
    const user = userEvent.setup()
    render(<ActiveCustodyListPage />, {
      wrapper: createWrapper('/custody/register'),
    })

    await screen.findByRole('link', { name: /AST-2023-C099/ })
    // First paint pins no status, so the `Issued` TrackedUnit row is not hidden
    // by an `Active` default, and the dropdown says "every status".
    expect(requestedParams[0]?.['status']).toBeUndefined()
    expect(await screen.findByText('SN-DUR-0007')).toBeInTheDocument()
    expect(screen.getByLabelText('تصفية حسب حالة العهدة')).toHaveTextContent('كل الحالات')

    await user.click(screen.getByLabelText('تصفية حسب حالة العهدة'))
    // The option list still renders every status.
    expect(await screen.findByRole('option', { name: 'مغلقة' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'نشطة' })).toBeInTheDocument()

    // Choosing a status sends it and the server narrows the list to that status.
    await user.click(screen.getByRole('option', { name: 'مصروفة' }))
    await waitFor(() =>
      expect(requestedParams).toContainEqual(
        expect.objectContaining({ status: 'Issued', page: '1' }),
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: /AST-2023-C099/ })).not.toBeInTheDocument(),
    )
    expect(screen.getByText('SN-DUR-0007')).toBeInTheDocument()
  })

  it.each([
    ['TrackedUnit', issuedTrackedUnitRow, 'SN-DUR-0007', 'مصروفة'],
    ['MaterialQuantity', activeMaterialQuantityRow, 'ورق تصوير', 'نشطة'],
  ] as const)(
    'resolves the %s register link into a detail page that shows the row',
    { timeout: 15000 },
    async (_type, durableRow, identifier, statusLabel) => {
      useCustodyHandlers([durableRow])
      const user = userEvent.setup()
      render(
        <MemoryRouter initialEntries={['/custody/register']}>
          <QueryClientProvider client={createQueryClient()}>
            <Routes>
              <Route path="/custody/register" element={<ActiveCustodyListPage />} />
              <Route path="/custody/:custodyId" element={<CustodyDetailPage />} />
            </Routes>
          </QueryClientProvider>
        </MemoryRouter>,
      )

      // The register links EVERY subject kind to the detail route; clicking a
      // durable row must land on its row, not on "not found".
      await user.click(await screen.findByRole('link', { name: identifier }))

      await screen.findByText('الحائز', undefined, { timeout: 10000 })
      expect(screen.queryByText('لم يتم العثور على العهدة.')).not.toBeInTheDocument()
      if (durableRow.holderDisplayName !== null) {
        expect(screen.getAllByText(durableRow.holderDisplayName).length).toBeGreaterThan(0)
      }
      expect(screen.getAllByText(statusLabel).length).toBeGreaterThan(0)
      // The subject-dependent status is transferable, and no nullable
      // identifier is ever rendered as `null`.
      expect(screen.getByText('مبادلة المسؤولية')).toBeInTheDocument()
      expect(document.body.textContent).not.toContain('null')
    },
  )

  it.each([
    ['TrackedUnit', returnedTrackedUnitRow],
    ['MaterialQuantity', materialQuantityRow],
  ] as const)(
    'offers no transfer for a %s row that can no longer be transferred',
    { timeout: 15000 },
    async (_type, durableRow) => {
      useCustodyHandlers([durableRow])
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${durableRow.custodyId}`),
      })

      await screen.findByText('الحائز', undefined, { timeout: 10000 })
      // The domain refuses transfer for a returned unit / fully returned
      // allocation, so the page must not offer it.
      expect(screen.queryByText('مبادلة المسؤولية')).not.toBeInTheDocument()
    },
  )

  it(
    'renders the detail page with holder and transfer card for an active row',
    { timeout: 15000 },
    async () => {
      useCustodyHandlers()
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${CUSTODY_ID}`),
      })

      // The row query reuses the scoped list endpoint; wait for either outcome.
      await screen.findByText('الحائز', undefined, { timeout: 10000 })
      const holder = screen.getByText('مديرية النقل والحراسة')
      expect(holder).toBeInTheDocument()
      expect(holder).toHaveAttribute('title', custodyRow.holderId)
      expect(holder.textContent).toBe('مديرية النقل والحراسة — وحدة تنظيمية')
      expect(document.body.textContent).not.toContain(custodyRow.holderId)
      expect(document.body.textContent).not.toContain('OrganizationalUnit:')
      expect(screen.getByText('حفظ تشغيلي')).toBeInTheDocument()
      expect(screen.getByText('أصل ثابت')).toBeInTheDocument()
      expect(
        screen.getByText('تُنشأ عهدة إلزامية، ويُسجّل كل أصل في سجل الأصول بمعرّف داخلي للمؤسسة.'),
      ).toBeInTheDocument()
      expect(screen.getByText('مبادلة المسؤولية')).toBeInTheDocument()
    },
  )

  // FQ17: the detail page of a warehouseless asset shows the Arabic warehouse
  // placeholder instead of the raw null.
  it(
    'renders the Arabic warehouse fallback on the detail page of a warehouseless asset',
    { timeout: 15000 },
    async () => {
      useCustodyHandlers([warehouselessRow])
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${CUSTODY_ID}`),
      })

      await screen.findByText('الحائز', undefined, { timeout: 10000 })
      expect(screen.getByText('المستودع')).toBeInTheDocument()
      expect(screen.getByText('غير محدد')).toBeInTheDocument()
      expect(document.body.textContent).not.toContain('null')
    },
  )

  // F-28: the live custody row carries the issue document's REFERENCE number,
  // so the page shows that and never the raw document guid.
  it(
    'renders the issue reference number instead of the raw document guid',
    { timeout: 15000 },
    async () => {
      useCustodyHandlers()
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${CUSTODY_ID}`),
      })

      await screen.findByText('الحائز', undefined, { timeout: 10000 })
      expect(screen.getByText('ISSUE-2026-0001')).toBeInTheDocument()
      expect(screen.queryByText(custodyRow.issueDocumentId)).not.toBeInTheDocument()
    },
  )

  // F-27: a missing row and a failed load are DIFFERENT facts and must not
  // wear the same sentence. The shared copy table owns the Arabic for the
  // server's `CUSTODIES_NOT_FOUND`.
  it(
    'shows the mapped not-found copy when the custody row does not exist',
    { timeout: 15000 },
    async () => {
      server.use(
        http.get(`${API_BASE_URL}/custodies`, () =>
          okPageJson([], { page: 1, pageSize: 100, totalCount: 0, totalPages: 0 }),
        ),
      )
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${CUSTODY_ID}`),
      })

      expect(
        await screen.findByText('لم يتم العثور على العهدة.', undefined, { timeout: 10000 }),
      ).toBeInTheDocument()
      expect(screen.queryByText('تعذّر تحميل العهدة')).not.toBeInTheDocument()
    },
  )

  it(
    'shows the mapped not-found copy when the server answers 404',
    { timeout: 15000 },
    async () => {
      server.use(
        http.get(`${API_BASE_URL}/custodies`, () => errJson(404, { code: 'CUSTODIES_NOT_FOUND' })),
      )
      render(<CustodyDetailPage />, {
        wrapper: createWrapper(`/custody/${CUSTODY_ID}`),
      })

      expect(
        await screen.findByText('لم يتم العثور على العهدة.', undefined, { timeout: 10000 }),
      ).toBeInTheDocument()
      expect(screen.queryByText('تعذّر تحميل العهدة')).not.toBeInTheDocument()
    },
  )

  it('keeps the load-failure copy when the read fails', { timeout: 15000 }, async () => {
    server.use(http.get(`${API_BASE_URL}/custodies`, () => new HttpResponse(null, { status: 500 })))
    render(<CustodyDetailPage />, {
      wrapper: createWrapper(
        `/custody/${CUSTODY_ID}`,
        new QueryClient({ defaultOptions: { queries: { retry: false } } }),
      ),
    })

    expect(
      await screen.findByText('تعذّر تحميل العهدة', undefined, { timeout: 10000 }),
    ).toBeInTheDocument()
    expect(screen.queryByText('لم يتم العثور على العهدة.')).not.toBeInTheDocument()
  })
})
