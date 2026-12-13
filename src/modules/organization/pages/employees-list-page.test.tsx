import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionScope } from '@/shared/auth/session.types'
import { okPageJson } from '@/test/msw/envelope'
import { createEmployee, createOrganizationalUnit, createSite } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const API_BASE_URL = '/api/v1'
const SITE_ID = '00000000-0000-4000-8000-0000000000a1'
const OTHER_SITE_ID = '00000000-0000-4000-8000-0000000000a2'
const WAREHOUSE_ID = '00000000-0000-4000-8000-0000000000a3'
const ORG_UNIT_ID = '00000000-0000-4000-8000-0000000000a4'
const CLEAR_FILTERS_LABEL = 'مسح جميع المرشحات'

const ENTERPRISE_SCOPE: SessionScope = {
  scopeType: 'Enterprise',
  scopeId: null,
  scopeName: 'المؤسسة',
}

type ScopeCacheKey =
  | { kind: 'enterprise' }
  | { kind: 'site'; id: string }
  | { kind: 'warehouse'; id: string }
  | undefined

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' } as
    | { kind: 'enterprise' }
    | { kind: 'site'; id: string }
    | { kind: 'warehouse'; id: string }
    | undefined,
  scope: {
    scopeType: 'Enterprise',
    scopeId: null,
    scopeName: 'المؤسسة',
  } as SessionScope | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({
    activeScopeCacheKey: activeScope.key,
    activeScope: activeScope.scope,
  }),
}))

import EmployeesListPage from './employees-list-page'

interface EmployeeRequest {
  page: string | null
  siteId: string | null
  orgUnitId: string | null
  search: string | null
  status: string | null
  sortBy: string | null
  sortDirection: string | null
}

function readRequestParams(request: Request): EmployeeRequest {
  const params = new URL(request.url).searchParams
  return {
    page: params.get('page'),
    siteId: params.get('siteId'),
    orgUnitId: params.get('orgUnitId'),
    search: params.get('search'),
    status: params.get('status'),
    sortBy: params.get('sortBy'),
    sortDirection: params.get('sortDirection'),
  }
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

function useScope(
  scopeType: SessionScope['scopeType'],
  scopeId: string | null,
  key: ScopeCacheKey,
) {
  activeScope.key = key
  activeScope.scope = { scopeType, scopeId, scopeName: 'نطاق الاختبار' }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  activeScope.scope = ENTERPRISE_SCOPE
})

describe('EmployeesListPage', () => {
  it('renders contract-backed employee rows and sends one-based server pagination', async () => {
    const employee = createEmployee()
    const orgUnit = createOrganizationalUnit()
    let receivedPage: string | null = null
    let receivedPageSize: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        const url = new URL(request.url)
        receivedPage = url.searchParams.get('page')
        receivedPageSize = url.searchParams.get('pageSize')
        return okPageJson([employee], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([createSite()])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { level: 1, name: 'الموظفون' })).toBeInTheDocument()
    expect(await screen.findByText(employee.fullName)).toBeInTheDocument()
    expect(screen.getByText(employee.employeeNumber)).toBeInTheDocument()
    // The org-unit label is joined from `employee.orgUnitId` against the
    // org-units list, because the projection carries no nested unit.
    expect(await screen.findByText(orgUnit.name)).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'الوحدة التنظيمية' })).toBeInTheDocument()
    // There is deliberately NO site column: an employee record cannot supply a
    // site name. The site names the directory knows about live in the filter.
    expect(screen.queryByRole('columnheader', { name: 'الموقع' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /إضافة موظف|تعديل/ })).not.toBeInTheDocument()
    // The wire page is one-based (`PaginationQueryParameters.Page` is
    // `[Range(1, 21474836)]`), and so is `useServerPagination`, so the page
    // number crosses unchanged. Subtracting one sent `page=0` and the backend
    // answered 400 REQUEST_VALIDATION_FAILED.
    expect(receivedPage).toBe('1')
    expect(receivedPageSize).toBe('10')
  })

  it('shows a dash when the employee org unit is missing from the loaded units list', async () => {
    const employee = createEmployee({ orgUnitId: '00000000-0000-4000-8000-00000000ffff' })

    server.use(
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([employee])),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      // The units list answers without the employee's unit, so the join misses.
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText(employee.fullName)).toBeInTheDocument()
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('sends site, org unit, status and sort together, all reset to page one', async () => {
    const user = userEvent.setup()
    const received: EmployeeRequest[] = []
    const site = createSite({ id: SITE_ID, name: 'المقر الرئيسي' })
    const otherSite = createSite({ id: OTHER_SITE_ID, name: 'فرع حلب' })
    const unit = createOrganizationalUnit({ id: ORG_UNIT_ID, name: 'الإدارة', siteId: SITE_ID })

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site, otherSite])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([unit])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()], {
          page: 1,
          pageSize: 10,
          totalCount: 30,
          totalPages: 3,
        })
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    await screen.findByText('موظف تجريبي')
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(received).toContainEqual(expect.objectContaining({ page: '2' })))

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب الموقع' }))
    await user.click(await screen.findByRole('option', { name: 'المقر الرئيسي' }))
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب الوحدة التنظيمية' }))
    await user.click(await screen.findByRole('option', { name: 'الإدارة' }))
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الموظف' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))
    await user.click(screen.getByRole('combobox', { name: 'ترتيب الموظفين' }))
    await user.click(await screen.findByRole('option', { name: 'الاسم (تنازلي)' }))

    // All four filters AND the default sort field survive together on one
    // request, and every change returns the client to the first server page.
    await waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          page: '1',
          siteId: SITE_ID,
          orgUnitId: ORG_UNIT_ID,
          status: 'Inactive',
          sortBy: 'FullName',
          sortDirection: 'Descending',
        }),
      ),
    )
  })

  it('keeps the other filters while the debounced search changes', async () => {
    const user = userEvent.setup()
    const received: EmployeeRequest[] = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })
    await screen.findByText('موظف تجريبي')

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الموظف' }))
    await user.click(await screen.findByRole('option', { name: 'نشط' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'بحث' }), {
      target: { value: 'أحمد' },
    })

    await waitFor(
      () =>
        expect(received).toContainEqual(
          expect.objectContaining({ search: 'أحمد', status: 'Active', page: '1' }),
        ),
      { timeout: 2000 },
    )
  })

  it('pins the bound site and sends it automatically for a Site-scoped session', async () => {
    useScope('Site', SITE_ID, { kind: 'site', id: SITE_ID })
    const received: EmployeeRequest[] = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([createSite({ id: SITE_ID })])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    const fixedSite = await screen.findByRole('combobox', { name: 'الموقع الملزم للنطاق' })
    expect(fixedSite).toBeDisabled()
    expect(screen.queryByRole('combobox', { name: 'تصفية حسب الموقع' })).not.toBeInTheDocument()
    await waitFor(() =>
      expect(received).toContainEqual(expect.objectContaining({ siteId: SITE_ID })),
    )
  })

  it('pins the single scoped site for a Warehouse-scoped session', async () => {
    useScope('Warehouse', WAREHOUSE_ID, { kind: 'warehouse', id: WAREHOUSE_ID })
    const received: EmployeeRequest[] = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () =>
        okPageJson([createSite({ id: SITE_ID, name: 'موقع المستودع' })]),
      ),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('موقع المستودع')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'الموقع الملزم للنطاق' })).toBeDisabled()
    await waitFor(() =>
      expect(received).toContainEqual(expect.objectContaining({ siteId: SITE_ID })),
    )
  })

  it('shows a placeholder and sends no site when the bound site is ambiguous', async () => {
    useScope('Site', SITE_ID, { kind: 'site', id: SITE_ID })
    const received: EmployeeRequest[] = []

    server.use(
      // The scoped sites list has no Active site for this scope: do not guess.
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('تعذّر تحديد الموقع الملزم')).toBeInTheDocument()
    await waitFor(() => expect(received).toContainEqual(expect.objectContaining({ siteId: null })))
  })

  it('does not pin a single site before the scope hydrates, then shows the scoped sites', async () => {
    const user = userEvent.setup()
    const received: EmployeeRequest[] = []
    const soleSite = createSite({ id: SITE_ID, name: 'موقع وحيد' })

    // The cache key is known, so /sites and /employees are enabled, but the scope object
    // has not hydrated yet — the window in which a single returned site used to be pinned.
    activeScope.key = { kind: 'enterprise' }
    activeScope.scope = undefined

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([soleSite])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    const view = render(<EmployeesListPage />, { wrapper: createWrapper() })

    // A loading placeholder, not the site inferred from the lone pre-hydration /sites response.
    expect(screen.getByText('جارٍ تحديد النطاق')).toBeInTheDocument()
    expect(screen.queryByText(soleSite.name)).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'تصفية حسب الموقع' })).toBeDisabled()
    await waitFor(() => expect(received.length).toBeGreaterThan(0))
    expect(received.every((request) => request.siteId === null)).toBe(true)

    // After hydration the Enterprise dropdown lists the allowed site and the filter is usable,
    // while no inferred siteId was ever sent.
    useScope('Enterprise', null, { kind: 'enterprise' })
    view.rerender(<EmployeesListPage />)

    const hydratedFilter = await screen.findByRole('combobox', { name: 'تصفية حسب الموقع' })
    await waitFor(() => expect(hydratedFilter).toBeEnabled())
    await user.click(hydratedFilter)
    expect(await screen.findByRole('option', { name: soleSite.name })).toBeInTheDocument()
    expect(received.every((request) => request.siteId === null)).toBe(true)
  })

  it('clears every user filter and restores the default ascending sort', async () => {
    const user = userEvent.setup()
    const received: EmployeeRequest[] = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, ({ request }) => {
        received.push(readRequestParams(request))
        return okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper() })
    await screen.findByText('موظف تجريبي')

    const clearButton = screen.getByRole('button', { name: CLEAR_FILTERS_LABEL })
    expect(clearButton).toBeDisabled()

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الموظف' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))
    await user.click(screen.getByRole('combobox', { name: 'ترتيب الموظفين' }))
    await user.click(await screen.findByRole('option', { name: 'الاسم (تنازلي)' }))

    await waitFor(() => expect(clearButton).toBeEnabled())
    await user.click(clearButton)

    await waitFor(() =>
      expect(received).toContainEqual(
        expect.objectContaining({
          page: '1',
          siteId: null,
          orgUnitId: null,
          status: null,
          search: null,
          sortBy: 'FullName',
          sortDirection: 'Ascending',
        }),
      ),
    )
    expect(clearButton).toBeDisabled()
  })

  it('distinguishes an empty scope from no results for the current filters', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
    )

    const view = render(<EmployeesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('لا يوجد موظفون ضمن نطاق العمل الحالي.')).toBeInTheDocument()
    expect(screen.queryByText('لم يتم العثور على موظفين يطابقون المرشّحات الحالية.')).toBeNull()

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الموظف' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))

    expect(
      await screen.findByText('لم يتم العثور على موظفين يطابقون المرشّحات الحالية.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('لا يوجد موظفون ضمن نطاق العمل الحالي.')).toBeNull()
    expect(screen.getAllByRole('button', { name: CLEAR_FILTERS_LABEL }).length).toBeGreaterThan(1)
    view.unmount()
  })

  it('retries a failed list request through the Arabic error state', async () => {
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([createEmployee()])
      }),
    )

    render(<EmployeesListPage />, { wrapper: createWrapper({ retry: false }) })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل الموظفين' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(attempts).toBe(2))
    expect(await screen.findByText('موظف تجريبي')).toBeInTheDocument()
  })
})
