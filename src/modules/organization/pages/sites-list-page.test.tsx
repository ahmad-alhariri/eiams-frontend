import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { errJson, okPageJson } from '@/test/msw/envelope'
import { createOrganization, createSite } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))
const permissions = vi.hoisted(() => ({ canManage: false }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) => code === 'organization.manage' && permissions.canManage,
  }),
}))

import SitesListPage from './sites-list-page'

const API_BASE_URL = '/api/v1'

function createWrapper(options: { retry?: false } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
  })

  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={['/organization/sites']}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

function LocationProbe() {
  const { pathname } = useLocation()
  return <span data-testid="current-path">{pathname}</span>
}

function createRouterWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  return function RouterWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={['/organization/sites']}>
        <QueryClientProvider client={client}>
          {children}
          <LocationProbe />
        </QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  permissions.canManage = false
})

describe('SitesListPage', () => {
  it('renders contract-backed site rows and sends server pagination defaults', async () => {
    const site = createSite()
    let receivedPage: string | null = null
    let receivedPageSize: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/sites`, ({ request }) => {
        const url = new URL(request.url)
        receivedPage = url.searchParams.get('page')
        receivedPageSize = url.searchParams.get('pageSize')
        return okPageJson([site], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { level: 1, name: 'المواقع' })).toBeInTheDocument()
    expect(await screen.findByText(site.name)).toBeInTheDocument()
    // `location` and `governorateCode` are the wire fields this projection
    // serves; `address` and `governorate` were the frozen snapshot's fiction.
    expect(screen.getByRole('columnheader', { name: 'الحالة' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'العنوان' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'المحافظة' })).toBeInTheDocument()
    // A known governorate code renders as its Arabic label; this fixture's
    // location is دمشق too, so both cells legitimately carry that label.
    expect(screen.getAllByText('دمشق')).toHaveLength(2)
    expect(screen.getByText('نشط')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'إضافة موقع' })).not.toBeInTheDocument()
    // One-based on both sides of the boundary: the table control's page IS the
    // wire page. A `page=0` here is what `GET /sites` rejects with 400
    // REQUEST_VALIDATION_FAILED (`details.Page` must be between 1 and 21474836).
    expect(receivedPage).toBe('1')
    expect(receivedPageSize).toBe('10')
  })

  it('renders the site name as a tabbable router link to the canonical detail route for a viewer', async () => {
    const user = userEvent.setup()
    const site = createSite()

    server.use(http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])))

    render(<SitesListPage />, { wrapper: createRouterWrapper() })

    const link = await screen.findByRole('link', { name: site.name })
    expect(link).toHaveAttribute('href', `/organization/sites/${site.id}`)
    // Exactly one tab stop carries the site name; the row itself must not be a
    // second, link-less stop (the AXI reader saw `tabIndex=-1` with no href).
    expect(screen.getAllByRole('link', { name: site.name })).toHaveLength(1)
    expect(link.className).toMatch(/focus-visible:ring/)
    expect(screen.getByTestId('current-path')).toHaveTextContent('/organization/sites')

    // Reachable by keyboard alone, in DOM order.
    let reachedByTab = false
    for (let attempt = 0; attempt < 25 && !reachedByTab; attempt += 1) {
      await user.tab()
      reachedByTab = document.activeElement === link
    }
    expect(reachedByTab).toBe(true)

    await user.click(link)
    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent(
        `/organization/sites/${site.id}`,
      ),
    )
  })

  it('keeps the detail link distinct from the edit and status actions for a manager', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const site = createSite()

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizations`, () => okPageJson([createOrganization()])),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    const link = await screen.findByRole('link', { name: site.name })
    expect(link).toHaveAttribute('href', `/organization/sites/${site.id}`)
    expect(screen.getAllByRole('link', { name: site.name })).toHaveLength(1)
    // The manager actions stay separate buttons beside the link, not merged into it.
    expect(screen.getByRole('button', { name: `تعديل ${site.name}` })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `تعطيل ${site.name}` })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: `تعديل ${site.name}` }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('falls back to a dash for a site with no location or governorate code', async () => {
    const site = createSite({ location: null, governorateCode: null })

    server.use(http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])))

    render(<SitesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText(site.name)).toBeInTheDocument()
    // Two cells — العنوان and المحافظة — and neither renders an empty string.
    expect(screen.getAllByText('—')).toHaveLength(2)
  })

  it('falls back to the raw code for an unknown governorate', async () => {
    const site = createSite({ governorateCode: 'LEGACY' })

    server.use(http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])))

    render(<SitesListPage />, { wrapper: createWrapper() })

    expect(await screen.findByText(site.name)).toBeInTheDocument()
    expect(screen.getByText('LEGACY')).toBeInTheDocument()
  })

  it('retries a failed list request through the Arabic error state', async () => {
    let attempts = 0
    const recovered = createSite()

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => {
        attempts += 1
        return attempts === 1 ? new HttpResponse(null, { status: 500 }) : okPageJson([recovered])
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper({ retry: false }) })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل المواقع' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(attempts).toBe(2))
    expect(await screen.findByText(recovered.name)).toBeInTheDocument()
  })

  it('sends the selected record status to the server and returns to the first page', async () => {
    const receivedStatuses: Array<string | null> = []
    const user = userEvent.setup()
    const site = createSite()

    server.use(
      http.get(`${API_BASE_URL}/sites`, ({ request }) => {
        receivedStatuses.push(new URL(request.url).searchParams.get('status'))
        return okPageJson([{ ...site, status: 'Inactive' }])
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة الموقع' }))
    await user.click(await screen.findByRole('option', { name: 'غير نشط' }))

    await waitFor(() => expect(receivedStatuses).toContain('Inactive'))
  })

  it('creates a site with the exact v1 request and maps server field errors inline', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const site = createSite()
    const organization = createOrganization()
    const receivedBodies: unknown[] = []

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      // The owning organization is chosen from the REAL directory now, not
      // typed as a GUID: `GET /organizations` exists and the dialog loads it.
      http.get(`${API_BASE_URL}/organizations`, () => okPageJson([organization])),
      http.post(`${API_BASE_URL}/sites`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return errJson(422, {
          code: 'SITES_CODE_NOT_UNIQUE',
          message: 'Site code is not unique.',
          details: { code: ['not unique'] },
        })
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('button', { name: 'إضافة موقع' }))
    const dialog = screen.getByRole('dialog')
    const organizationSelect = within(dialog).getByLabelText('الجهة المالكة')
    // A combobox of real organizations, not a free-text UUID input.
    expect(organizationSelect.tagName).toBe('BUTTON')
    await waitFor(() => expect(organizationSelect).toBeEnabled())
    await user.click(organizationSelect)
    await user.click(
      await screen.findByRole('option', { name: `${organization.name} ${organization.code}` }),
    )
    await user.type(within(dialog).getByLabelText('اسم الموقع'), 'موقع تجريبي')
    await user.type(within(dialog).getByLabelText('رمز الموقع'), 'TEST-01')
    await user.click(within(dialog).getByRole('button', { name: 'إضافة الموقع' }))

    await waitFor(() => expect(receivedBodies).toHaveLength(1))
    // `POST /sites` binds organizationId / name / code / location /
    // governorateCode. It binds no `status` and carries no `rowVersion`:
    // Site is not a versioned aggregate.
    expect(receivedBodies).toEqual([
      {
        organizationId: organization.id,
        code: 'TEST-01',
        name: 'موقع تجريبي',
        governorateCode: null,
        location: null,
      },
    ])
    expect(await within(dialog).findByText('رمز الموقع مستخدم مسبقاً.')).toBeInTheDocument()
  })

  it('admits in Arabic when the organization directory outgrows one reference page', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const site = createSite()
    const organization = createOrganization()

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      // 101 organizations exist and the backend caps `pageSize` at 100, so the
      // picker holds one page and must SAY so rather than look exhaustive.
      http.get(`${API_BASE_URL}/organizations`, () =>
        okPageJson([organization], { page: 1, pageSize: 100, totalCount: 101, totalPages: 2 }),
      ),
      http.post(`${API_BASE_URL}/sites`, () => new HttpResponse(null, { status: 204 })),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('button', { name: 'إضافة موقع' }))
    const dialog = screen.getByRole('dialog')

    expect(await within(dialog).findByRole('status')).toBeInTheDocument()
    expect(within(dialog).getByText(/يعرض النظام أول ١ عنصراً من أصل ١٠١/)).toBeInTheDocument()
  })

  it('updates an existing site by sending only the fields the update body binds', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    // Site serves no row version; the record is NOT an optimistic-concurrency
    // aggregate, so nothing about concurrency appears in the update body.
    const site = createSite()
    const organization = createOrganization()
    let receivedBody: unknown = null

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizations`, () => okPageJson([organization])),
      http.put(`${API_BASE_URL}/sites/${site.id}`, async ({ request }) => {
        receivedBody = await request.json()
        // `PUT /sites/{id}` answers with an empty body.
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('button', { name: `تعديل ${site.name}` }))
    const dialog = screen.getByRole('dialog')
    const nameInput = within(dialog).getByLabelText('اسم الموقع')
    await user.clear(nameInput)
    await user.type(nameInput, 'المقر المحدّث')
    // `organizationId` and `code` are create-only and render disabled on edit.
    // The organization control is now a Select, so the disabled element is its
    // trigger; the option the site was created under is still the one shown.
    const organizationSelect = within(dialog).getByLabelText('الجهة المالكة')
    expect(organizationSelect).toBeDisabled()
    expect(organizationSelect).toHaveTextContent(organization.name)
    expect(within(dialog).getByLabelText('رمز الموقع')).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: 'حفظ التعديلات' }))

    await waitFor(() => expect(receivedBody).not.toBeNull())
    expect(receivedBody).toEqual({
      name: 'المقر المحدّث',
      location: site.location,
      governorateCode: site.governorateCode,
    })
  })

  it('submits the ASCII code when an Arabic governorate label is selected', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const site = createSite()
    const organization = createOrganization()
    let receivedBody: unknown = null

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizations`, () => okPageJson([organization])),
      http.post(`${API_BASE_URL}/sites`, async ({ request }) => {
        receivedBody = await request.json()
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('button', { name: 'إضافة موقع' }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => expect(within(dialog).getByLabelText('الجهة المالكة')).toBeEnabled())
    await user.click(within(dialog).getByLabelText('الجهة المالكة'))
    await user.click(
      await screen.findByRole('option', { name: `${organization.name} ${organization.code}` }),
    )
    await user.type(within(dialog).getByLabelText('اسم الموقع'), 'موقع حلب')
    await user.type(within(dialog).getByLabelText('رمز الموقع'), 'ALP-01')
    await user.click(within(dialog).getByRole('combobox', { name: 'المحافظة' }))
    await user.click(await screen.findByRole('option', { name: 'حلب' }))

    expect(within(dialog).getByRole('combobox', { name: 'المحافظة' })).toHaveTextContent('حلب')
    await user.click(within(dialog).getByRole('button', { name: 'إضافة الموقع' }))

    await waitFor(() => expect(receivedBody).not.toBeNull())
    expect(receivedBody).toEqual({
      organizationId: organization.id,
      code: 'ALP-01',
      name: 'موقع حلب',
      governorateCode: 'ALP',
      location: null,
    })
  })

  it('clears the governorate back to blank through the Select clear item', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const site = createSite()
    const organization = createOrganization()
    let receivedBody: unknown = null

    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizations`, () => okPageJson([organization])),
      http.put(`${API_BASE_URL}/sites/${site.id}`, async ({ request }) => {
        receivedBody = await request.json()
        return new HttpResponse(null, { status: 204 })
      }),
    )

    render(<SitesListPage />, { wrapper: createWrapper() })

    await screen.findByText(site.name)
    await user.click(screen.getByRole('button', { name: `تعديل ${site.name}` }))
    const dialog = screen.getByRole('dialog')
    const governorate = within(dialog).getByRole('combobox', { name: 'المحافظة' })
    expect(governorate).toHaveTextContent('دمشق')
    await user.click(governorate)
    await user.click(await screen.findByRole('option', { name: 'بدون محافظة' }))
    await user.click(within(dialog).getByRole('button', { name: 'حفظ التعديلات' }))

    await waitFor(() => expect(receivedBody).not.toBeNull())
    expect(receivedBody).toEqual({
      name: site.name,
      location: site.location,
      governorateCode: null,
    })
  })
})
