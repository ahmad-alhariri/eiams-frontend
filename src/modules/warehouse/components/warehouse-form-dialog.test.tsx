import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { type PropsWithChildren } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { organizationQueryKeys } from '@/modules/organization/hooks/use-organization-queries'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'

import { apiJson, okPageJson } from '@/test/msw/envelope'
import { createOrganizationalUnit, createSite, createWarehouse } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({ key: { kind: 'enterprise' as const } }))
// A warehouse manager holds `warehouse.manage`; the org lookups additionally
// need `organization.view`. Each test states which actor it renders.
const permissions = vi.hoisted(() => ({ canViewOrganization: false }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))
vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) =>
      code === 'organization.view' ? permissions.canViewOrganization : code === 'warehouse.manage',
  }),
}))

import { WarehouseFormDialog, type WarehouseFormDialogProps } from './warehouse-form-dialog'

const API_BASE_URL = '/api/v1'

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function createWrapper(client: QueryClient) {
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

function renderDialog(
  props: Pick<WarehouseFormDialogProps, 'warehouse'> & Partial<WarehouseFormDialogProps>,
  client: QueryClient = createQueryClient(),
) {
  const onSubmit = vi.fn(props.onSubmit ?? (async () => {}))
  const view = render(
    <WarehouseFormDialog
      open
      isPending={false}
      onOpenChange={() => {}}
      {...props}
      onSubmit={onSubmit}
    />,
    { wrapper: createWrapper(client) },
  )
  return { onSubmit, client, ...view }
}

/** Let any request a regression would fire reach its MSW handler. */
async function flushAsyncWork() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

afterEach(() => {
  permissions.canViewOrganization = false
  vi.restoreAllMocks()
})

describe('WarehouseFormDialog', () => {
  it('keeps an edit saveable for a warehouse.manage-only actor without requesting the guarded lookups', async () => {
    const warehouse = createWarehouse()
    let sitesRequests = 0
    let organizationalUnitsRequests = 0
    const user = userEvent.setup()
    server.use(
      // Both endpoints require organization.view (GetSitesController.cs:19 and
      // the organizational-units controller); answer 403 if a regression fires.
      http.get(`${API_BASE_URL}/sites`, () => {
        sitesRequests += 1
        return apiJson({ detailAr: 'ممنوع.' }, { status: 403 })
      }),
      http.get(`${API_BASE_URL}/organizational-units`, () => {
        organizationalUnitsRequests += 1
        return apiJson({ detailAr: 'ممنوع.' }, { status: 403 })
      }),
    )

    const { onSubmit } = renderDialog({ warehouse })

    const dialog = screen.getByRole('dialog')
    // The record's own values stay visible even though no lookup can run.
    const siteTrigger = within(dialog).getByRole('combobox', { name: 'الموقع' })
    expect(siteTrigger).toHaveTextContent(warehouse.siteId)
    expect(siteTrigger).toBeDisabled()
    const orgUnitTrigger = within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' })
    expect(orgUnitTrigger).toHaveTextContent(warehouse.organizationalUnitId as string)
    expect(orgUnitTrigger).toBeDisabled()
    // A denied lookup must not render the 403-driven error surface.
    expect(within(dialog).queryByText('تعذّر تحميل الوحدات التنظيمية')).not.toBeInTheDocument()
    expect(within(dialog).getByText(/لا تملك صلاحية عرض المواقع/)).toBeInTheDocument()

    const nameInput = within(dialog).getByLabelText('اسم المستودع')
    await user.clear(nameInput)
    await user.type(nameInput, 'اسم محدّث')
    const save = within(dialog).getByRole('button', { name: 'حفظ التعديلات' })
    expect(save).toBeEnabled()
    await user.click(save)

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0]?.[0]).toMatchObject({
      siteId: warehouse.siteId,
      organizationalUnitId: warehouse.organizationalUnitId,
      name: 'اسم محدّث',
    })
    await flushAsyncWork()
    expect(sitesRequests).toBe(0)
    expect(organizationalUnitsRequests).toBe(0)
  })

  it('disables the create pickers with an Arabic hint instead of an error state for a warehouse.manage-only actor', async () => {
    let sitesRequests = 0
    let organizationalUnitsRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => {
        sitesRequests += 1
        return apiJson({ detailAr: 'ممنوع.' }, { status: 403 })
      }),
      http.get(`${API_BASE_URL}/organizational-units`, () => {
        organizationalUnitsRequests += 1
        return apiJson({ detailAr: 'ممنوع.' }, { status: 403 })
      }),
    )

    renderDialog({ warehouse: null })

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/لا تملك صلاحية عرض المواقع/)).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'الموقع' })).toBeDisabled()
    expect(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' })).toBeDisabled()
    expect(within(dialog).queryByText('تعذّر تحميل الوحدات التنظيمية')).not.toBeInTheDocument()

    await flushAsyncWork()
    expect(sitesRequests).toBe(0)
    expect(organizationalUnitsRequests).toBe(0)
  })

  it('never surfaces cached site or unit data - or a cached failure - to a warehouse.manage-only actor', async () => {
    const warehouse = createWarehouse()
    const site = createSite({ id: warehouse.siteId, name: 'موقع مخزّن' })
    const orgUnit = createOrganizationalUnit({
      id: warehouse.organizationalUnitId as string,
      name: 'وحدة مخزّنة',
    })
    const query = { page: 1, pageSize: MAX_WIRE_PAGE_SIZE }
    const client = createQueryClient()
    const pageOf = <T,>(items: T[]) => ({
      items,
      page: 1,
      pageSize: MAX_WIRE_PAGE_SIZE,
      // More rows than loaded, so the limit note would render if unguarded.
      totalItems: items.length + 1,
      totalPages: 2,
      hasPreviousPage: false,
      hasNextPage: true,
    })
    // An earlier authorized session left both lists cached; a disabled query
    // keeps serving that cache unless the permission guards it.
    client.setQueryData(organizationQueryKeys.sites({ kind: 'enterprise' }, query), pageOf([site]))
    const unitsKey = organizationQueryKeys.organizationalUnits({ kind: 'enterprise' }, query)
    client.setQueryData(unitsKey, pageOf([orgUnit]))
    // A cached FAILURE must stay hidden too: seed it beside the cached data.
    const unitsQuery = client.getQueryCache().find({ queryKey: unitsKey })
    unitsQuery?.setState({ ...unitsQuery.state, status: 'error', error: new Error('فشل مخزّن') })

    renderDialog({ warehouse }, client)

    const dialog = screen.getByRole('dialog')
    // The record's own ids still render; the cached labels never replace them.
    expect(within(dialog).getByRole('combobox', { name: 'الموقع' })).toHaveTextContent(
      warehouse.siteId,
    )
    expect(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' })).toHaveTextContent(
      warehouse.organizationalUnitId as string,
    )
    expect(screen.queryByText(site.name)).not.toBeInTheDocument()
    expect(screen.queryByText(orgUnit.name)).not.toBeInTheDocument()
    // The popups only mount when opened, and both triggers are disabled here.
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(screen.queryByText(/تُعرض المواقع من أول مئة موقع فقط/)).not.toBeInTheDocument()
    expect(
      screen.queryByText(/تُعرض الوحدات التنظيمية من أول مئة وحدة فقط/),
    ).not.toBeInTheDocument()
    expect(within(dialog).queryByText('تعذّر تحميل الوحدات التنظيمية')).not.toBeInTheDocument()
  })

  it('does not request the lookups while the dialog is closed, even with organization.view', async () => {
    permissions.canViewOrganization = true
    let sitesRequests = 0
    let organizationalUnitsRequests = 0
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => {
        sitesRequests += 1
        return okPageJson([])
      }),
      http.get(`${API_BASE_URL}/organizational-units`, () => {
        organizationalUnitsRequests += 1
        return okPageJson([])
      }),
    )

    renderDialog({ warehouse: null, open: false })
    await flushAsyncWork()

    expect(sitesRequests).toBe(0)
    expect(organizationalUnitsRequests).toBe(0)
  })

  it('keeps resolving site and unit labels when organization.view is held', async () => {
    permissions.canViewOrganization = true
    const warehouse = createWarehouse()
    const site = createSite({ id: warehouse.siteId })
    const orgUnit = createOrganizationalUnit({ id: warehouse.organizationalUnitId as string })
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([site])),
      http.get(`${API_BASE_URL}/organizational-units`, () => okPageJson([orgUnit])),
    )

    renderDialog({ warehouse })

    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByText(site.name)).toBeInTheDocument()
    expect(await within(dialog).findByText(orgUnit.name)).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'الوحدة التنظيمية' })).toBeEnabled()
    expect(within(dialog).queryByText(/لا تملك صلاحية عرض المواقع/)).not.toBeInTheDocument()
  })

  it('keeps the organizational-unit error surface for a permitted actor when the read fails', async () => {
    permissions.canViewOrganization = true
    server.use(
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/organizational-units`, () =>
        apiJson({ detailAr: 'خطأ في الخادم.' }, { status: 500 }),
      ),
    )

    renderDialog({ warehouse: createWarehouse() })

    expect(await screen.findByText('تعذّر تحميل الوحدات التنظيمية')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'حفظ التعديلات' })).toBeDisabled()
  })
})
