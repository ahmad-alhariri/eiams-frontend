import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { describe, expect, it } from 'vitest'

import DashboardPage from '@/app/pages/dashboard-page'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import type { DashboardReport } from '@/modules/reports/types/reports.types'
import { okJson } from '@/test/msw/envelope'
import { createSession, createSessionScope } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const API_BASE_URL = '/api/v1'

/** The live singleton of flat counters (`DashboardReportResponse`). */
const DASHBOARD: DashboardReport = {
  warehouseCount: 6,
  stockedMaterialCount: 7,
  totalOnHandQuantity: 531,
  assetCount: 15,
  activeCustodyCount: 6,
  openDocumentCount: 54,
  activeInventoryCountCount: 4,
  generatedAtUtc: '2026-10-27T04:14:19.3288988Z',
}

function sessionWith(codes: readonly string[]): SessionResponse {
  return createSession({
    activeScope: createSessionScope({ scopeType: 'Warehouse' }),
    permissionCodes: [...codes],
  })
}

/**
 * Seeds the one cached session the real `usePermission` observer reads, so the
 * dashboard page is exercised through its production permission predicate
 * rather than a stubbed hook.
 */
function createWrapper(codes: readonly string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(authSessionQueryKey, sessionWith(codes))

  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

describe('DashboardPage', () => {
  it('renders the reused dashboard panel with the server counters when report.view is held', async () => {
    server.use(http.get(`${API_BASE_URL}/reports/dashboard`, () => okJson(DASHBOARD)))

    render(<DashboardPage />, { wrapper: createWrapper(['report.view']) })

    expect(screen.getByRole('heading', { level: 1, name: 'لوحة المعلومات' })).toBeInTheDocument()
    expect(await screen.findByText('عدد المستودعات')).toBeInTheDocument()
    expect(screen.getByText('عدد الأصول')).toBeInTheDocument()
    expect(await screen.findByText(/آخر تحديث:/)).toBeInTheDocument()
  })

  it('keeps the page visible without report.view and mounts no dashboard query', async () => {
    let dashboardRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/dashboard`, () => {
        dashboardRequests += 1
        return okJson(DASHBOARD)
      }),
    )

    render(<DashboardPage />, { wrapper: createWrapper(['catalog.view']) })

    // The route guard admits any operational view; the KPI surface is the
    // report-permissioned part, so it degrades to the calm empty state.
    expect(await screen.findByText('لوحة المؤشرات غير متاحة')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'لوحة المعلومات' })).toBeInTheDocument()
    expect(screen.queryByText('عدد المستودعات')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(dashboardRequests).toBe(0)
  })

  it('renders the same fallback and sends no request for a session with no permissions', async () => {
    let dashboardRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/dashboard`, () => {
        dashboardRequests += 1
        return okJson(DASHBOARD)
      }),
    )

    const { container } = render(<DashboardPage />, { wrapper: createWrapper([]) })

    expect(await screen.findByText('لوحة المؤشرات غير متاحة')).toBeInTheDocument()
    expect(container.querySelector('[dir="rtl"]')).not.toBeNull()
    expect(dashboardRequests).toBe(0)
  })

  it('surfaces the panel’s Arabic error and retries without inventing metrics', async () => {
    let dashboardRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/reports/dashboard`, () => {
        dashboardRequests += 1
        return dashboardRequests === 1
          ? HttpResponse.json({ message: 'Internal server error' }, { status: 500 })
          : okJson(DASHBOARD)
      }),
    )
    const user = userEvent.setup()

    render(<DashboardPage />, { wrapper: createWrapper(['report.view']) })

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('عدد المستودعات')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    expect(await screen.findByText('عدد المستودعات')).toBeInTheDocument()
    expect(dashboardRequests).toBe(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
