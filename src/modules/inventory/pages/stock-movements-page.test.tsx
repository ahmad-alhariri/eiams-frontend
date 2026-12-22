import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import type { StockMovement } from '@/modules/inventory/types/inventory.api-types'
import { arMonthName, formatArabicDate } from '@/shared/ui/calendar-utils'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { createAuthTokenResponse } from '@/test/msw/factories'
import { wireStockMovement } from '@/test/msw/inventory-wire-fixtures'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import StockMovementsPage from './stock-movements-page'

const API_BASE_URL = '/api/v1'

/**
 * The ledger reads the handwritten wire contract, so the fixture is
 * `wireStockMovement` rather than the generated `createStockMovement`. The
 * material difference is `postedBy`: the C# `StockMovementResponse` projects
 * `Guid PostedBy`, so the wire value is a bare UUID string. The ledger's
 * "رُحّلت بواسطة" column renders exactly that string.
 */
function createMovement(overrides: Partial<StockMovement> = {}): StockMovement {
  return wireStockMovement(overrides)
}

function createWrapper(options: { retry?: false } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
  })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('StockMovementsPage', () => {
  it('renders the immutable Arabic ledger and sends default server ordering with one-based pagination', async () => {
    const movement = createMovement()
    let requestQuery: Record<string, string> | undefined
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        requestQuery = Object.fromEntries(new URL(request.url).searchParams)
        return okPageJson([movement], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'حركات المخزون' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('المستودع المركزي')).toBeInTheDocument()
    expect(screen.getByText('حاسوب مكتبي')).toBeInTheDocument()
    expect(screen.getByText('استلام')).toBeInTheDocument()
    expect(screen.getByText('+٥')).toBeInTheDocument()
    expect(screen.getByText('RCP-2026-0001')).toBeInTheDocument()
    // `postedBy` is the UUID string the backend serves, so the ledger shows it
    // verbatim — there is no nested display name on the projection.
    expect(screen.getByText(movement.postedBy)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'عرض تفاصيل حركة 00000000…' })).toHaveAttribute(
      'href',
      `/inventory/movements/${movement.id}`,
    )
    expect(screen.queryByRole('button', { name: /إضافة|تعديل|حذف/ })).not.toBeInTheDocument()
    expect(requestQuery).toMatchObject({
      page: '1',
      pageSize: '10',
      sortBy: 'PostedAt',
      sortDirection: 'Descending',
    })
  })

  it('forwards only contracted sorting and resets the server page after a sort or filter change', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createMovement()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })
    await screen.findByText('المستودع المركزي')
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requests.at(-1)?.['page']).toBe('2'))

    await user.click(screen.getByRole('button', { name: 'التغير في الرصيد' }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        sortBy: 'QuantityDelta',
        sortDirection: 'Ascending',
      }),
    )

    const today = new Date()
    const postedOn = new Date(today.getFullYear(), today.getMonth(), 15)
    await user.click(screen.getByRole('button', { name: 'من تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(postedOn) }))

    // A half-filled range is never sent (the server's DateRangeLimits 400s on
    // it); the missing bound is named inline, as on the audit explorer.
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'حدّد «من تاريخ الترحيل» و«إلى تاريخ الترحيل» معًا.',
      ),
    )
    expect(requests.every((query) => !('fromUtc' in query) && !('toUtc' in query))).toBe(true)
    expect(screen.getByRole('button', { name: 'إلى تاريخ الترحيل' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )

    const postedTo = new Date(today.getFullYear(), today.getMonth(), 20)
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(postedTo) }))
    await waitFor(() => {
      expect(requests.at(-1)?.['page']).toBe('1')
      expect(requests.at(-1)?.['fromUtc']).toBe(postedOn.toISOString())
      expect(requests.at(-1)?.['toUtc']).toBe(
        new Date(
          postedTo.getFullYear(),
          postedTo.getMonth(),
          postedTo.getDate(),
          23,
          59,
          59,
          999,
        ).toISOString(),
      )
    })

    expect(screen.queryByRole('button', { name: 'مرجع المستند' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'رُحّلت بواسطة' })).not.toBeInTheDocument()
  })

  it('applies the selected canonical movement type without a legacy Return option', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createMovement()])
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })
    await screen.findByText('المستودع المركزي')
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب نوع الحركة' }))
    await user.click(await screen.findByRole('option', { name: 'تحويل صادر' }))

    await waitFor(() => expect(requests.at(-1)?.['movementType']).toBe('TransferOut'))
    expect(screen.queryByRole('option', { name: /إرجاع/ })).not.toBeInTheDocument()
  })

  it('qualifies opposite-effect adjustment rows while keeping literal filter labels and API value', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    const movements = [
      // Real AXI case: a compensating `AdjustmentIn` with delta -2 is not an increase.
      createMovement({
        id: '00000000-0000-4000-8000-000000000201',
        movementType: 'AdjustmentIn',
        quantityDelta: -2,
      }),
      createMovement({
        id: '00000000-0000-4000-8000-000000000202',
        movementType: 'AdjustmentOut',
        quantityDelta: 3,
      }),
      createMovement({
        id: '00000000-0000-4000-8000-000000000203',
        movementType: 'AdjustmentIn',
        quantityDelta: 5,
      }),
      createMovement({
        id: '00000000-0000-4000-8000-000000000204',
        movementType: 'AdjustmentOut',
        quantityDelta: -4,
      }),
      createMovement({
        id: '00000000-0000-4000-8000-000000000205',
        movementType: 'AdjustmentIn',
        quantityDelta: 0,
      }),
      createMovement({
        id: '00000000-0000-4000-8000-000000000206',
        movementType: 'Receipt',
        quantityDelta: -1,
      }),
    ]
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson(movements, {
          page: 1,
          pageSize: 10,
          totalCount: movements.length,
          totalPages: 1,
        })
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('تسوية بالزيادة (أثرها نقص في الرصيد)')).toBeInTheDocument()
    expect(screen.getByText('تسوية بالنقص (أثرها زيادة في الرصيد)')).toBeInTheDocument()
    // Normal-sign adjustments (plus the zero-delta control) keep the literal label.
    expect(screen.getAllByText('تسوية بالزيادة')).toHaveLength(2)
    expect(screen.getAllByText('تسوية بالنقص')).toHaveLength(1)
    // Other movement types are unaffected by the qualifier.
    expect(screen.getByText('استلام')).toBeInTheDocument()
    expect(screen.queryByText(/عكس|إلغاء|استرداد|مرتبط/)).not.toBeInTheDocument()

    // Filters keep the literal labels, and the API still receives the canonical enum.
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب نوع الحركة' }))
    expect(await screen.findByRole('option', { name: 'تسوية بالزيادة' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'تسوية بالنقص' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'تسوية بالزيادة' }))
    await waitFor(() => expect(requests.at(-1)?.['movementType']).toBe('AdjustmentIn'))
  })

  it('renders Arabic RTL date pickers instead of native mm/dd/yyyy inputs', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, () => okPageJson([createMovement()])),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })
    await screen.findByText('المستودع المركزي')

    expect(document.querySelector('input[type="datetime-local"]')).toBeNull()
    expect(document.querySelector('input[type="date"]')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'من تاريخ الترحيل' }))

    const calendar = screen.getByRole('grid').closest('[data-slot="calendar"]')
    expect(calendar).toHaveAttribute('dir', 'rtl')
    const today = new Date()
    expect(screen.getByText(`${arMonthName(today)} ${today.getFullYear()}`)).toBeInTheDocument()
    expect(screen.getByText('سبت')).toBeInTheDocument()
    expect(screen.queryByText(/mm\/dd\/yyyy/)).not.toBeInTheDocument()
  })

  it('includes a movement posted at 10:00 on the picked «to» day by sending the local end-of-day as toUtc', async () => {
    const user = userEvent.setup()
    const today = new Date()
    const pickedDay = new Date(today.getFullYear(), today.getMonth(), 15)
    const movement = createMovement({
      postedAtUtc: new Date(
        pickedDay.getFullYear(),
        pickedDay.getMonth(),
        pickedDay.getDate(),
        10,
      ).toISOString(),
    })
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        requests.push(query)
        // Emulate the server's half-open [fromUtc, toUtc) range filter.
        const postedMs = Date.parse(movement.postedAtUtc)
        const inRange =
          (query['fromUtc'] === undefined || postedMs >= Date.parse(query['fromUtc'])) &&
          (query['toUtc'] === undefined || postedMs < Date.parse(query['toUtc']))
        return okPageJson(inRange ? [movement] : [])
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })
    await screen.findByText('المستودع المركزي')

    await user.click(screen.getByRole('button', { name: 'من تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(pickedDay) }))
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(pickedDay) }))

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        fromUtc: pickedDay.toISOString(),
        toUtc: new Date(
          pickedDay.getFullYear(),
          pickedDay.getMonth(),
          pickedDay.getDate(),
          23,
          59,
          59,
          999,
        ).toISOString(),
      }),
    )
    expect(await screen.findByText('المستودع المركزي')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('never sends an inverted date range and says which bound has to move', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([createMovement()])
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper() })
    await screen.findByText('المستودع المركزي')

    const today = new Date()
    const later = new Date(today.getFullYear(), today.getMonth(), 20)
    const earlier = new Date(today.getFullYear(), today.getMonth(), 10)
    await user.click(screen.getByRole('button', { name: 'من تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(later) }))
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الترحيل' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(earlier) }))

    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(requests.every((query) => !('fromUtc' in query) && !('toUtc' in query))).toBe(true)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('يجب أن يكون «إلى تاريخ الترحيل» بعد «من تاريخ الترحيل».')
    expect(screen.getByRole('button', { name: /إلى تاريخ الترحيل/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('renders the shared session-expired copy for a 401 instead of a connection message', async () => {
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(createAuthTokenResponse())),
      http.get(`${API_BASE_URL}/inventory/movements`, () =>
        errJson(401, { code: 'AUTHENTICATION_REQUIRED', message: 'Unauthorized.' }),
      ),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper({ retry: false }) })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل حركات المخزون' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('انتهت الجلسة. يرجى تسجيل الدخول مجدداً.')).toBeInTheDocument()
    expect(screen.queryByText(/تحقق من الاتصال/)).not.toBeInTheDocument()
  })

  it('renders accessible Arabic error and empty states and allows a retry', async () => {
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/inventory/movements`, () => {
        attempts += 1
        return attempts === 1 ? new HttpResponse(null, { status: 500 }) : okPageJson([])
      }),
    )

    render(<StockMovementsPage />, { wrapper: createWrapper({ retry: false }) })
    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل حركات المخزون' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('heading', { name: 'لا توجد حركات مخزون' })).toBeInTheDocument()
    expect(attempts).toBe(2)
  })
})
