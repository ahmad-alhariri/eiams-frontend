import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { okJson, okPageJson } from '@/test/msw/envelope'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { ComponentProps, PropsWithChildren } from 'react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ROUTE_PATHS } from '@/config/routes'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import type { UserFormValues } from '@/modules/admin/schemas/user.schemas'
import {
  createRoleProjection,
  createSession,
  createUserDirectoryRow,
  createUserRoleScope,
} from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

/**
 * Test seam for the edit branch of `submitForm`: the real dialog's edit mode
 * fails its OWN validation (its reset omits the create-only schema fields), a
 * pre-existing defect outside this slice. Wrapping the real dialog with a button
 * that calls its `onSubmit` directly lets this page's edit-success path be
 * exercised without changing that dialog.
 */
const editSubmit = vi.hoisted(() => ({ values: null as UserFormValues | null }))

vi.mock('@/modules/admin/components/user-form-dialog', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/modules/admin/components/user-form-dialog')>()
  type DialogProps = ComponentProps<typeof actual.UserFormDialog>
  return {
    ...actual,
    UserFormDialog: (props: DialogProps) => (
      <>
        <actual.UserFormDialog {...props} />
        {props.open && props.user !== null ? (
          <button
            type="button"
            onClick={() => {
              if (editSubmit.values !== null) void props.onSubmit(editSubmit.values)
            }}
          >
            TEST SUBMIT EDIT
          </button>
        ) : null}
      </>
    ),
  }
})

import UsersListPage from './users-list-page'

const API_BASE_URL = '/api/v1'
const USER_ID = '00000000-0000-4000-8000-000000000099'
const USER_NAME = 'مستخدم اختباري'

/** Pinned so the row's `roleId` and the catalogue's `id` are the same role. */
const ROLE_ID = '00000000-0000-4000-8000-0000000000e5'

/** Renders the registered detail route with its bound `userId` for row-click tests. */
function UserDetailRouteMarker() {
  const { userId } = useParams()
  return <p data-testid="user-detail-route">{userId}</p>
}

function createWrapper(
  options: { readonly retry?: false; readonly permissions?: readonly string[] } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
  })
  if (options.permissions !== undefined) {
    client.setQueryData(
      authSessionQueryKey,
      createSession({ permissionCodes: options.permissions }),
    )
  }

  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={[ROUTE_PATHS.adminUsers]}>
        <QueryClientProvider client={client}>
          <Routes>
            <Route path={ROUTE_PATHS.adminUsers} element={children} />
            <Route path={ROUTE_PATHS.adminUserDetail} element={<UserDetailRouteMarker />} />
          </Routes>
        </QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  editSubmit.values = null
})

describe('UsersListPage', () => {
  it('renders contract-backed user rows and sends zero-based server pagination', async () => {
    const account = createUserDirectoryRow()
    let receivedPage: string | null = null
    let receivedPageSize: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        const url = new URL(request.url)
        receivedPage = url.searchParams.get('page')
        receivedPageSize = url.searchParams.get('pageSize')
        return okPageJson([account], { page: 1, pageSize: 10, totalCount: 11, totalPages: 2 })
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { level: 1, name: 'المستخدمون' })).toBeInTheDocument()
    expect(await screen.findByText(account.firstName + ' ' + account.lastName)).toBeInTheDocument()
    expect(screen.getByText(account.email)).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'الحالة' })).toBeInTheDocument()
    expect(screen.getByText('نشط')).toBeInTheDocument()
    expect(receivedPage).toBe('1')
    expect(receivedPageSize).toBe('10')
  })

  it('sends debounced text search to the server and resets the current page', async () => {
    const user = userEvent.setup()
    const receivedSearches: Array<string | null> = []

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        const url = new URL(request.url)
        receivedSearches.push(url.searchParams.get('search'))
        return okPageJson([createUserDirectoryRow()])
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')
    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), ' أحمد ')

    await waitFor(() => expect(receivedSearches).toContain(' أحمد '))
  })

  it('omits the status and assignment filters when neither is selected', async () => {
    let receivedStatus: string | null = 'unset'
    let receivedHasRoleScope: string | null = 'unset'

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        const url = new URL(request.url)
        receivedStatus = url.searchParams.get('status')
        receivedHasRoleScope = url.searchParams.get('hasRoleScope')
        return okPageJson([createUserDirectoryRow()])
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')
    expect(receivedStatus).toBeNull()
    expect(receivedHasRoleScope).toBeNull()
  })

  it('sends the selected Active status to the server', async () => {
    const user = userEvent.setup()
    const receivedStatuses: Array<string | null> = []

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        receivedStatuses.push(new URL(request.url).searchParams.get('status'))
        return okPageJson([createUserDirectoryRow()])
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')
    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستخدم' }))
    await user.click(await screen.findByRole('option', { name: 'نشط' }))

    await waitFor(() => expect(receivedStatuses).toContain('Active'))
  })

  it('sends hasRoleScope=false only while the no-assignment filter is checked', async () => {
    const user = userEvent.setup()
    const received: Array<string | null> = []

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        received.push(new URL(request.url).searchParams.get('hasRoleScope'))
        return okPageJson([createUserDirectoryRow()])
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')
    const noAssignment = screen.getByRole('checkbox', { name: 'بدون إسناد دور' })
    expect(noAssignment).not.toBeChecked()
    await user.click(noAssignment)

    expect(noAssignment).toBeChecked()
    await waitFor(() => expect(received).toContain('false'))
  })

  it('sends both filters together and resets the server page on a filter change', async () => {
    const user = userEvent.setup()
    const requests: Array<{
      page: string | null
      status: string | null
      hasRoleScope: string | null
    }> = []

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        const url = new URL(request.url)
        requests.push({
          page: url.searchParams.get('page'),
          status: url.searchParams.get('status'),
          hasRoleScope: url.searchParams.get('hasRoleScope'),
        })
        return okPageJson([createUserDirectoryRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requests.at(-1)?.page).toBe('2'))

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستخدم' }))
    await user.click(await screen.findByRole('option', { name: 'موقوف' }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        status: 'Suspended',
        hasRoleScope: null,
      }),
    )

    await user.click(screen.getByRole('checkbox', { name: 'بدون إسناد دور' }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        status: 'Suspended',
        hasRoleScope: 'false',
      }),
    )
  })

  it('removes both filter params once they are cleared', async () => {
    const user = userEvent.setup()
    const requests: Array<{
      page: string | null
      status: string | null
      hasRoleScope: string | null
    }> = []

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, ({ request }) => {
        const url = new URL(request.url)
        requests.push({
          page: url.searchParams.get('page'),
          status: url.searchParams.get('status'),
          hasRoleScope: url.searchParams.get('hasRoleScope'),
        })
        return okPageJson([createUserDirectoryRow()], {
          page: 1,
          pageSize: 10,
          totalCount: 21,
          totalPages: 3,
        })
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await screen.findByText('مستخدم اختباري')

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستخدم' }))
    await user.click(await screen.findByRole('option', { name: 'نشط' }))
    const noAssignment = screen.getByRole('checkbox', { name: 'بدون إسناد دور' })
    await user.click(noAssignment)
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({ status: 'Active', hasRoleScope: 'false' }),
    )

    await user.click(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستخدم' }))
    await user.click(await screen.findByRole('option', { name: 'الكل' }))
    await user.click(screen.getByRole('checkbox', { name: 'بدون إسناد دور' }))
    expect(screen.getByRole('combobox', { name: 'تصفية حسب حالة المستخدم' })).toHaveTextContent(
      'الكل',
    )
    expect(screen.getByRole('checkbox', { name: 'بدون إسناد دور' })).not.toBeChecked()

    // Clearing returns the query to the unfiltered key, which is still fresh in
    // cache; move to a not-yet-fetched page to observe the wire query with both
    // filter params OMITTED rather than sent empty.
    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({ page: '2', status: null, hasRoleScope: null }),
    )
  })

  it('retries a failed list request through the Arabic error state', async () => {
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([createUserDirectoryRow()])
      }),
    )

    render(<UsersListPage />, { wrapper: createWrapper({ retry: false }) })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل المستخدمين' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(attempts).toBe(2))
    expect(await screen.findByText('مستخدم اختباري')).toBeInTheDocument()
  })

  it('renders the Arabic role label from the catalogue, not the served role code', async () => {
    // The directory row joins to `Role.Name`, so what the server sends is the CODE.
    // The Arabic label is served only by GET /admin/roles, which this page already
    // fetches — the column used to ignore it and print `SYSTEM_ADMIN` in an Arabic
    // table.
    const row = createUserDirectoryRow({ roleId: ROLE_ID, roleName: 'SYSTEM_ADMIN' })
    const role = createRoleProjection({ id: ROLE_ID, name: 'SYSTEM_ADMIN', nameAr: 'مدير النظام' })

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([row])),
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([role])),
    )

    render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage', 'admin.role.view'] }),
    })

    expect(await screen.findByText('مدير النظام')).toBeInTheDocument()
    expect(screen.queryByText('SYSTEM_ADMIN')).not.toBeInTheDocument()
  })

  it('falls back to the served role code when the catalogue is not readable', async () => {
    // GET /admin/roles needs `admin.role.view`, which `admin.user.manage` does not
    // imply. A viewer without it still reads the directory, so the row's own
    // server-resolved code is shown rather than a label that was never fetched.
    const row = createUserDirectoryRow({ roleId: ROLE_ID, roleName: 'SYSTEM_ADMIN' })

    server.use(http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([row])))

    render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage'] }),
    })

    expect(await screen.findByText('SYSTEM_ADMIN')).toBeInTheDocument()
    expect(screen.queryByText('مدير النظام')).not.toBeInTheDocument()
  })

  it('keeps a failed role-catalogue read distinguishable from an empty one, and retries it', async () => {
    // The role catalogue is a SECONDARY read: the directory comes from the
    // users read, and the roles only fill the create dialog's role picker. A
    // failed read used to render as "no roles are configured" — an empty,
    // disabled picker with no Arabic reason and no retry.
    const row = createUserDirectoryRow({ roleId: ROLE_ID, roleName: 'SYSTEM_ADMIN' })
    const role = createRoleProjection({ id: ROLE_ID, name: 'SYSTEM_ADMIN', nameAr: 'مدير النظام' })
    let roleAttempts = 0

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([row])),
      http.get(`${API_BASE_URL}/admin/roles`, () => {
        roleAttempts += 1
        return roleAttempts === 1 ? new HttpResponse(null, { status: 500 }) : okPageJson([role])
      }),
    )

    render(<UsersListPage />, {
      wrapper: createWrapper({
        retry: false,
        permissions: ['admin.user.manage', 'admin.role.view'],
      }),
    })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل الأدوار' })).toBeInTheDocument()
    // The action that would consume the empty list stays closed until the
    // catalogue is readable again.
    expect(screen.getByRole('button', { name: 'مستخدم جديد' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(roleAttempts).toBe(2))
    await waitFor(() =>
      expect(
        screen.queryByRole('heading', { name: 'تعذّر تحميل الأدوار' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('button', { name: 'مستخدم جديد' })).toBeEnabled()
  })

  it('shows an em dash for a user with no assignment, not an empty cell', async () => {
    // An account can exist before its assignment does. The backend sends roleId,
    // roleName and scopeType as three nulls together.
    const row = createUserDirectoryRow({ roleId: null, roleName: null, scopeId: null })
    const other = createUserDirectoryRow({
      id: '00000000-0000-4000-8000-0000000000f6',
      email: 'assigned.user@eiams.local',
      firstName: 'أحمد',
      lastName: 'محمد',
      roleId: ROLE_ID,
      roleName: 'SYSTEM_ADMIN',
    })

    server.use(http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([row, other])))

    const { container } = render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage', 'admin.role.view'] }),
    })

    await screen.findByText('مستخدم اختباري')
    // Queried off the DOM rather than by ARIA role: a native `<table>` carries no
    // explicit `role="table"`, so its cells are not exposed as `rowcell`.
    const cells = Array.from(container.querySelectorAll('tbody td')).map((cell) => cell.textContent)
    expect(cells).toContain('—')
    expect(cells).toContain('SYSTEM_ADMIN')
  })

  it('navigates to the registered user detail route when a row is clicked', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () =>
        okPageJson([createUserDirectoryRow({ id: USER_ID })]),
      ),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    await user.click(await screen.findByText(USER_NAME))

    expect(await screen.findByTestId('user-detail-route')).toHaveTextContent(USER_ID)
  })

  it('keeps row keyboard activation to the user detail route', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () =>
        okPageJson([createUserDirectoryRow({ id: USER_ID })]),
      ),
    )

    render(<UsersListPage />, { wrapper: createWrapper() })

    const row = await screen.findByRole('button', { name: 'فتح تفاصيل الصف' })
    expect(row).toHaveAttribute('tabindex', '0')
    row.focus()
    await user.keyboard('{Enter}')

    expect(await screen.findByTestId('user-detail-route')).toHaveTextContent(USER_ID)
  })

  it('opens the edit dialog without navigating to the detail route', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () =>
        okPageJson([createUserDirectoryRow({ id: USER_ID })]),
      ),
    )

    render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage'] }),
    })

    await user.click(await screen.findByRole('button', { name: `تعديل ${USER_NAME}` }))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('تعديل المستخدم')).toBeInTheDocument()
    expect(screen.queryByTestId('user-detail-route')).not.toBeInTheDocument()
  })

  it('navigates to the created user detail route after a successful create', async () => {
    const user = userEvent.setup()
    const createdId = '00000000-0000-4000-8000-0000000000cd'
    const role = createRoleProjection({ id: ROLE_ID, name: 'SYSTEM_ADMIN', nameAr: 'مدير النظام' })
    let posted = false

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([createUserDirectoryRow()])),
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([role])),
      http.post(`${API_BASE_URL}/admin/users`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>
        posted = body['email'] === 'sara@eiams.local'
        // The create response is the sole source of the new account's id: the
        // list has not been refetched with the new row yet.
        return okJson({
          id: createdId,
          email: 'sara@eiams.local',
          username: 'sara.ali',
          firstName: 'سارة',
          lastName: 'علي',
          assignment: createUserRoleScope({ roleId: ROLE_ID }),
        })
      }),
    )

    render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage', 'admin.role.view'] }),
    })

    await user.click(await screen.findByRole('button', { name: 'مستخدم جديد' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('البريد الإلكتروني'), 'sara@eiams.local')
    await user.type(within(dialog).getByLabelText('اسم الدخول'), 'sara.ali')
    await user.type(within(dialog).getByLabelText('الاسم الأول'), 'سارة')
    await user.type(within(dialog).getByLabelText('اسم العائلة'), 'علي')
    await user.type(within(dialog).getByLabelText('كلمة المرور الأولية'), 'Password123!')
    await user.click(within(dialog).getByRole('combobox', { name: 'الدور' }))
    await user.click(await screen.findByRole('option', { name: 'مدير النظام' }))

    await user.click(within(dialog).getByRole('button', { name: 'إضافة مستخدم' }))

    expect(await screen.findByTestId('user-detail-route')).toHaveTextContent(createdId)
    expect(posted).toBe(true)
  })

  it('stays on the list after a successful edit instead of navigating to the detail route', async () => {
    const user = userEvent.setup()
    let putCalled = false
    const row = createUserDirectoryRow({ id: USER_ID })
    editSubmit.values = {
      email: row.email,
      username: row.username,
      firstName: row.firstName,
      lastName: row.lastName,
      password: '',
      roleId: '',
      scopeType: 'Enterprise',
      scopeId: '',
    }

    server.use(
      http.get(`${API_BASE_URL}/admin/users`, () => okPageJson([row])),
      http.put(`${API_BASE_URL}/admin/users/${USER_ID}`, () => {
        putCalled = true
        return okJson(null)
      }),
    )

    render(<UsersListPage />, {
      wrapper: createWrapper({ permissions: ['admin.user.manage'] }),
    })

    await user.click(await screen.findByRole('button', { name: `تعديل ${USER_NAME}` }))
    // The seam button lives in the page content, which the modal marks inert;
    // fireEvent dispatches straight to it, unlike userEvent's pointer checks.
    fireEvent.click(screen.getByText('TEST SUBMIT EDIT'))

    await waitFor(() => expect(putCalled).toBe(true))
    expect(screen.queryByTestId('user-detail-route')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'المستخدمون' })).toBeInTheDocument()
  })

  it.each([
    { status: 'Active', label: 'إيقاف', title: 'تأكيد إيقاف المستخدم' },
    { status: 'Suspended', label: 'تنشيط', title: 'تأكيد تنشيط المستخدم' },
  ] as const)(
    'opens the $label confirmation without navigating to the detail route',
    async ({ status, label, title }) => {
      const user = userEvent.setup()
      server.use(
        http.get(`${API_BASE_URL}/admin/users`, () =>
          okPageJson([createUserDirectoryRow({ id: USER_ID, status })]),
        ),
      )

      render(<UsersListPage />, {
        wrapper: createWrapper({ permissions: ['admin.user.manage'] }),
      })

      await user.click(await screen.findByRole('button', { name: `${label} ${USER_NAME}` }))

      expect(await screen.findByText(title)).toBeInTheDocument()
      expect(screen.queryByTestId('user-detail-route')).not.toBeInTheDocument()
    },
  )
})
