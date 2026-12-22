import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, getConfig, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import { errJson, okJson, okPageJson } from '@/test/msw/envelope'

import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import {
  createEmployee,
  createRoleProjection,
  createSession,
  createUserRoleScope,
  createUserDetail,
} from '@/test/msw/factories'
import { server } from '@/test/msw/server'
import { toast } from '@/shared/ui/toast-manager'
import { formatDateTime } from '@/shared/utils/format'

import UserDetailPage from './user-detail-page'

const activeScope = vi.hoisted(() => ({ key: { kind: 'enterprise' as const } }))
const permissions = vi.hoisted(() => ({
  canManage: true,
  canViewRoles: true,
  canManageOrg: true,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

// Success/error feedback is asserted through the shared toast manager rather than
// a rendered viewport. Clear the call history between cases so an edit's toast
// cannot leak into another test's assertions.
vi.mock('@/shared/ui/toast-manager', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

const API_BASE_URL = '/api/v1'
const USER_ID = '00000000-0000-4000-8000-000000000099'
const SITE_ID = '00000000-0000-4000-8000-000000000071'
const ROLE_A = createRoleProjection({
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'SYSTEM_ADMIN',
  nameAr: 'مدير النظام',
  // Enterprise-only, so the editor must not offer Site or Warehouse for it.
  allowedScopeTypes: ['Enterprise'],
  rowVersion: 3,
})
const ROLE_B = createRoleProjection({
  id: '00000000-0000-4000-8000-0000000000b2',
  name: 'WH_MGR',
  nameAr: 'مدير المستودع',
  allowedScopeTypes: ['Site', 'Warehouse'],
  rowVersion: 5,
})

function PageWrapper({ children }: PropsWithChildren) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(
    authSessionQueryKey,
    createSession({
      permissionCodes: [
        'admin.user.view',
        ...(permissions.canManage ? ['admin.user.manage'] : []),
        ...(permissions.canViewRoles ? ['admin.role.view'] : []),
        ...(permissions.canManageOrg ? ['organization.manage'] : []),
        'sites.view',
      ],
    }),
  )
  return (
    <MemoryRouter initialEntries={[`/admin/users/${USER_ID}`]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/admin/users/:userId" element={children} />
          <Route path="/admin/users" element={<p>قائمة المستخدمين</p>} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

function seedEnterpriseAssignment() {
  server.use(
    http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
      okJson(createUserDetail({ id: USER_ID })),
    ),
    // The singular resource (D-SRS-01): one object, never a collection.
    http.get(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, () =>
      okJson(
        createUserRoleScope({
          id: '00000000-0000-4000-8000-0000000000c1',
          roleId: ROLE_A.id,
          roleName: ROLE_A.name,
          scopeType: 'Enterprise',
          scopeId: null,
          rowVersion: 4,
        }),
      ),
    ),
    http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([ROLE_A, ROLE_B])),
  )
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
  permissions.canManage = true
  permissions.canViewRoles = true
  permissions.canManageOrg = true
  vi.mocked(toast.success).mockClear()
  vi.mocked(toast.error).mockClear()
})

/**
 * WHY THIS SUITE CARRIES ITS OWN BUDGETS
 * --------------------------------------
 *
 * This suite drives a real integration chain — the shared 300 ms search
 * debounce (`useDebounce`), the MSW-intercepted round trip, and the React /
 * Base-UI re-render that publishes the result — and under the full parallel run
 * (300+ files, 15 workers on 16 logical CPUs) every step of that chain is
 * served late. TWO DIFFERENT budgets are exhausted, and which one trips first
 * differs from run to run on an unchanged tree:
 *
 *  - RTL's per-assertion budget (DEFAULT 1000 ms). Measured under 30-way CPU
 *    contention: "Unable to find role=\"option\" and name \"المستودع المركزي في
 *    دمشق\"" — the debounced search had not published its option yet.
 *  - the per-TEST budget. Measured under the same load: "Test timed out in
 *    20000ms" (on the disposal suite's 200-character reason test, whose body is
 *    201 keystrokes). Vitest's own `testTimeout` (20 s, `vite.config.ts`) IS
 *    this budget, and the bead's own evidence — the whole suite is green under
 *    `--testTimeout=25000` — proves it is the dominant one, because a Vitest
 *    timeout cannot cure an RTL assertion timeout.
 *
 * A third mechanism is not a budget at all: Base UI's combobox popup is a
 * modal focus manager, so while it is open — or while its teardown is still
 * pending — the rest of the document is `aria-hidden`, and RTL's role queries
 * ignore aria-hidden subtrees. A synchronous `getByRole` landing in that window
 * fails with "Unable to find an accessible element with the role ..." about an
 * element that IS in the DOM. The queries below therefore WAIT for the element
 * (`findByRole`) instead of demanding it synchronously.
 *
 * The budgets are scoped to THIS SUITE: the RTL async-assertion budget is
 * raised for these tests only (and restored afterwards), and the suite carries
 * its own test timeout. No global override is added and no assertion is
 * relaxed — a wrong element still fails, it just fails after the real round
 * trip has had time to land.
 */
const ASYNC_ASSERTION_TIMEOUT = 8_000

/** The suite's own test timeout, so a slow round trip is not a test timeout. */
const SUITE_TIMEOUT = 30_000

describe('UserDetailPage', { timeout: SUITE_TIMEOUT }, () => {
  const defaultAsyncUtilTimeout = getConfig().asyncUtilTimeout
  beforeAll(() => configure({ asyncUtilTimeout: ASYNC_ASSERTION_TIMEOUT }))
  afterAll(() => configure({ asyncUtilTimeout: defaultAsyncUtilTimeout }))

  it('replaces the single assignment with the role scope and version it was read at', async () => {
    const user = userEvent.setup()
    const receivedBodies: unknown[] = []
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/sites`, () =>
        okPageJson([
          { siteId: SITE_ID, code: 'ALE', nameAr: 'موقع حلب', rowVersion: 1, status: 'Active' },
        ]),
      ),
      http.put(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson(
          createUserRoleScope({
            roleId: ROLE_B.id,
            roleName: ROLE_B.name,
            scopeType: 'Site',
            scopeId: SITE_ID,
            rowVersion: 5,
          }),
        )
      }),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByRole('heading', { name: 'تفاصيل المستخدم' })).toBeInTheDocument()

    // Switch the role to WH_MGR, which permits Site, then choose the site target.
    await user.click(await screen.findByRole('combobox', { name: /الدور/ }))
    await user.click(await screen.findByRole('option', { name: ROLE_B.nameAr }))

    // Choosing a role whose allowedScopeTypes excludes Enterprise must move the
    // scope type off Enterprise, otherwise the save would be refused by the server.
    await user.click(await screen.findByRole('combobox', { name: /النطاق/ }))
    await user.click(await screen.findByRole('option', { name: 'موقع' }))

    // AsyncSelect's Base UI input carries the combobox role, not textbox.
    await user.click(await screen.findByRole('combobox', { name: 'موقع' }))
    await user.type(await screen.findByRole('combobox', { name: 'موقع' }), 'حلب')
    await user.click(await screen.findByRole('option', { name: /موقع حلب/ }))

    await user.click(await screen.findByRole('button', { name: 'حفظ التعيين' }))

    await waitFor(() =>
      expect(receivedBodies).toEqual([
        {
          roleId: ROLE_B.id,
          scopeType: 'Site',
          scopeId: SITE_ID,
          // The assignment's own version, not the user summary's rowVersion of 7.
          expectedRowVersion: 4,
        },
      ]),
    )
    expect(screen.getByRole('button', { name: 'حفظ التعيين' })).toBeEnabled()
  })

  it('renders the creation date through the shared Arabic formatDateTime formatter', async () => {
    const createdAtUtc = '2026-08-15T10:30:00Z'
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(createUserDetail({ id: USER_ID, createdAtUtc })),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    const creationLabel = await screen.findByText('تاريخ الإنشاء')
    const creationField = creationLabel.parentElement!
    expect(creationField).toHaveTextContent(formatDateTime(createdAtUtc))
    expect(creationField).not.toHaveTextContent(createdAtUtc)
  })

  it('keeps the Arabic role label in the closed role trigger', async () => {
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    // Guards the shared `Select` label-resolution fix: the closed role trigger
    // must keep rendering the resolved Arabic label, never the role's raw UUID.
    const roleTrigger = await screen.findByRole('combobox', { name: /الدور/ })
    await waitFor(() => expect(roleTrigger).toHaveTextContent(ROLE_A.nameAr))
    expect(roleTrigger).toHaveTextContent('مدير النظام')
    expect(roleTrigger).not.toHaveTextContent(ROLE_A.id)
  })

  it('offers only the scope types the chosen role permits', async () => {
    const user = userEvent.setup()
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    // SYSTEM_ADMIN is Enterprise-only.
    await user.click(await screen.findByRole('combobox', { name: /النطاق/ }))
    expect(await screen.findByRole('option', { name: 'مستوى المؤسسة' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'مستودع' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'موقع' })).not.toBeInTheDocument()
  })

  it('hides the scope identifier for an Enterprise assignment and offers no add-row action', async () => {
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(
      await screen.findByText(/نطاق المؤسسة لا يتطلب تحديد موقع أو مستودع/u),
    ).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'مستودع' })).not.toBeInTheDocument()
    // D-SRS-01: one assignment, always. There is no way to add a second row.
    expect(screen.queryByRole('button', { name: /إضافة تعيين/ })).not.toBeInTheDocument()
  })

  it('blocks a missing role with Arabic inline validation', async () => {
    const user = userEvent.setup()
    // A user with no assignment starts with an empty role, which is the only
    // state where the required-role rule can be violated.
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(createUserDetail({ id: USER_ID })),
      ),
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, () =>
        errJson(404, {
          code: 'UserRoleScopes.AssignmentNotFound',
          message: 'The user does not have a role and scope assignment',
        }),
      ),
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([ROLE_A, ROLE_B])),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    await user.click(await screen.findByRole('button', { name: 'حفظ التعيين' }))

    expect(await screen.findByText('يجب اختيار دور صالح.')).toBeInTheDocument()
  })

  it('submits version zero for a user who has no assignment yet', async () => {
    const user = userEvent.setup()
    const receivedBodies: unknown[] = []
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(createUserDetail({ id: USER_ID })),
      ),
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, () =>
        // The backend answers AssignmentNotFound when the row is absent, and the
        // service translates that to null rather than an error.
        errJson(404, {
          code: 'UserRoleScopes.AssignmentNotFound',
          message: 'The user does not have a role and scope assignment',
        }),
      ),
      http.get(`${API_BASE_URL}/sites`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([ROLE_A, ROLE_B])),
      http.put(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson(
          createUserRoleScope({ roleId: ROLE_A.id, roleName: ROLE_A.name, rowVersion: 1 }),
        )
      }),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    // The empty assignment is a normal state, not an error state.
    expect(await screen.findByRole('button', { name: 'حفظ التعيين' })).toBeInTheDocument()

    await user.click(await screen.findByRole('combobox', { name: /الدور/ }))
    await user.click(await screen.findByRole('option', { name: ROLE_A.nameAr }))
    await user.click(await screen.findByRole('button', { name: 'حفظ التعيين' }))

    await waitFor(() =>
      expect(receivedBodies).toEqual([
        { roleId: ROLE_A.id, scopeType: 'Enterprise', scopeId: null, expectedRowVersion: 0 },
      ]),
    )
  })

  it.each([
    { canManage: false, canViewRoles: false, label: 'read-only user viewer' },
    { canManage: false, canViewRoles: true, label: 'read-only user and role viewer' },
    { canManage: true, canViewRoles: false, label: 'user manager without role-catalog access' },
  ])(
    'does not request an unused role catalog for a $label',
    async ({ canManage, canViewRoles }) => {
      let roleCatalogRequests = 0
      permissions.canManage = canManage
      permissions.canViewRoles = canViewRoles
      seedEnterpriseAssignment()
      server.use(
        http.get(`${API_BASE_URL}/admin/roles`, () => {
          roleCatalogRequests += 1
          return new HttpResponse(null, { status: 403 })
        }),
      )

      render(<UserDetailPage />, { wrapper: PageWrapper })

      if (!canViewRoles) {
        // Without admin.role.view the assignment is neither read nor rendered:
        // the profile stays visible and the editor with all its controls is
        // hidden entirely, so there is nothing to save or pick.
        expect(await screen.findByText('بيانات الحساب')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'حفظ التعيين' })).not.toBeInTheDocument()
        expect(screen.queryByRole('combobox', { name: /الدور/ })).not.toBeInTheDocument()
        expect(screen.queryByText(/عرض للقراءة فقط/u)).not.toBeInTheDocument()
      } else {
        // Without role-catalog access the role is shown from the assignment's own code,
        // never invented and never fetched.
        expect(await screen.findByText(ROLE_A.name)).toBeInTheDocument()

        if (canManage) {
          expect(screen.getByRole('button', { name: 'حفظ التعيين' })).toBeInTheDocument()
          expect(screen.getByText(/تتطلب تغيير الدور صلاحية عرض الأدوار/u)).toBeInTheDocument()
          expect(screen.queryByRole('button', { name: /إضافة تعيين/ })).not.toBeInTheDocument()
        } else {
          expect(screen.queryByRole('button', { name: 'حفظ التعيين' })).not.toBeInTheDocument()
          expect(screen.getByText(/عرض للقراءة فقط/u)).toBeInTheDocument()
        }
      }
      await waitFor(() => expect(roleCatalogRequests).toBe(0))
    },
  )

  it.each([
    {
      status: 409,
      // Normalised from the C# `UserRoleScopes.RowVersionMismatch`, which the
      // backend emits and `normalizeWireErrorCode` upper-snake-cases.
      code: 'USER_ROLE_SCOPES_ROW_VERSION_MISMATCH',
      details: {},
      expected: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    },
    {
      status: 409,
      code: 'USER_ROLE_SCOPES_ROLE_NOT_ALLOWED_AT_SCOPE',
      details: {},
      // The screen prefers detailAr when the code carries one, because it tells the
      // administrator what to change.
      expected: 'اختر دوراً مسموحاً في هذا النطاق.',
    },
    {
      status: 403,
      code: 'USER_ROLE_SCOPES_ASSIGNMENT_OUTSIDE_ADMINISTRATOR_SCOPE',
      details: {},
      expected: 'الإسناد المطلوب خارج نطاق صلاحيتك الإدارية.',
    },
  ])(
    'renders Arabic mutation feedback for HTTP $status $code',
    async ({ status, code, details, expected }) => {
      const user = userEvent.setup()
      seedEnterpriseAssignment()
      server.use(
        http.put(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, () =>
          errJson(status, { code, details }),
        ),
      )
      render(<UserDetailPage />, { wrapper: PageWrapper })

      await user.click(await screen.findByRole('button', { name: 'حفظ التعيين' }))

      expect(await screen.findByText(expected)).toBeInTheDocument()
    },
  )

  it('renders an actionable Arabic error state when the assignment request fails', async () => {
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(createUserDetail({ id: USER_ID })),
      ),
      http.get(
        `${API_BASE_URL}/admin/users/${USER_ID}/role-scope`,
        () => new HttpResponse(null, { status: 500 }),
      ),
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([ROLE_A])),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تعيين المستخدم' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeInTheDocument()
  })

  it('keeps the user profile visible without assignment controls when admin.role.view is missing', async () => {
    // Route access needs only admin.user.view. Without admin.role.view the
    // assignment read is gated off (the backend requires admin.role.view for
    // it and would refuse with 403, mocked here); that must not blank the
    // whole page — the profile read succeeded, so its details stay visible
    // and no assignment editor or write control is offered.
    permissions.canManage = false
    permissions.canViewRoles = false
    permissions.canManageOrg = false
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            email: 'profile.only@eiams.local',
            firstName: 'ملف',
            lastName: 'فقط',
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}/role-scope`, () =>
        errJson(403, { code: 'FORBIDDEN', message: 'Forbidden' }),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByText('بيانات الحساب')).toBeInTheDocument()
    expect(await screen.findByText('profile.only@eiams.local')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'تفاصيل المستخدم' })).toBeInTheDocument()

    // The whole page is not replaced by the fatal assignment ErrorState.
    expect(
      screen.queryByRole('heading', { name: 'تعذّر تحميل تعيين المستخدم' }),
    ).not.toBeInTheDocument()

    // No assignment editor or write controls are shown.
    expect(screen.queryByRole('button', { name: 'حفظ التعيين' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /الدور/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /النطاق/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /إضافة تعيين/ })).not.toBeInTheDocument()
  })

  it('offers unlink only for a suspended account linked to an inactive employee', async () => {
    const employeeId = '00000000-0000-4000-8000-000000000052'
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            status: 'Suspended',
            employeeId,
            employeeName: 'موظف مرتبط',
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees/${employeeId}`, () =>
        okJson(createEmployee({ id: employeeId, status: 'Inactive' })),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByRole('button', { name: 'فصل الموظف' })).toBeInTheDocument()
  })

  it('hides unlink while the linked employee is still active', async () => {
    const employeeId = '00000000-0000-4000-8000-000000000053'
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            status: 'Suspended',
            employeeId,
            employeeName: 'موظف نشط مرتبط',
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees/${employeeId}`, () =>
        okJson(createEmployee({ id: employeeId, status: 'Active' })),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    await screen.findByText('موظف نشط مرتبط')
    expect(screen.queryByRole('button', { name: 'فصل الموظف' })).not.toBeInTheDocument()
  })

  it('shows the link control to a user manager who also has organization.manage', async () => {
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    // The default fixture has no linked employee, so link is the offered control.
    expect(await screen.findByRole('button', { name: 'ربط موظف' })).toBeInTheDocument()
  })

  it('shows the link control with organization.manage alone, without admin.user.manage', async () => {
    // FQ06: link/unlink require only employees.manage (= organization.manage)
    // on the backend, so a viewer without admin.user.manage still gets the
    // employee link control (and stays without the user-edit action).
    permissions.canManage = false
    permissions.canManageOrg = true
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByRole('button', { name: 'ربط موظف' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'تعديل' })).not.toBeInTheDocument()
  })

  it('hides the link control for a user manager without organization.manage', async () => {
    permissions.canManageOrg = false
    seedEnterpriseAssignment()
    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByText('لا يوجد موظف مرتبط')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'ربط موظف' })).not.toBeInTheDocument()
  })

  it('hides the unlink control without organization.manage even when canOfferUnlink holds', async () => {
    permissions.canManageOrg = false
    const employeeId = '00000000-0000-4000-8000-000000000054'
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            status: 'Suspended',
            employeeId,
            employeeName: 'موظف مرتبط',
          }),
        ),
      ),
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/employees/${employeeId}`, () =>
        okJson(createEmployee({ id: employeeId, status: 'Inactive' })),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByText('موظف مرتبط')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'فصل الموظف' })).not.toBeInTheDocument()
  })

  it.each([
    { status: 'Active', label: 'نشط', variantClass: 'bg-success' },
    { status: 'Suspended', label: 'موقوف', variantClass: 'bg-critical' },
  ] as const)(
    'renders the $status account status with the shared user StatusBadge',
    async ({ status, label, variantClass }) => {
      seedEnterpriseAssignment()
      server.use(
        http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
          okJson(createUserDetail({ id: USER_ID, status })),
        ),
        http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      )

      render(<UserDetailPage />, { wrapper: PageWrapper })

      const statusLabel = await screen.findByText('الحالة')
      const badge = statusLabel.parentElement!.querySelector('[data-status]')
      expect(badge).not.toBeNull()
      expect(badge).toHaveAttribute('data-status', status)
      expect(badge).toHaveTextContent(label)
      expect(badge).toHaveClass(variantClass)
    },
  )

  it('offers an Arabic edit action that opens the shared dialog seeded with the loaded user', async () => {
    const user = userEvent.setup()
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            email: 'seeded.user@eiams.local',
            username: 'seeded.login',
            firstName: 'أحمد',
            lastName: 'محمد',
            rowVersion: 7,
          }),
        ),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    await user.click(await screen.findByRole('button', { name: 'تعديل' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'تعديل المستخدم' })).toBeInTheDocument()
    // Edit mode is seeded from the detail read, not from a fresh account.
    expect(within(dialog).getByLabelText('البريد الإلكتروني')).toHaveValue(
      'seeded.user@eiams.local',
    )
    expect(within(dialog).getByLabelText('اسم الدخول')).toHaveValue('seeded.login')
    expect(within(dialog).getByLabelText('الاسم الأول')).toHaveValue('أحمد')
    expect(within(dialog).getByLabelText('اسم العائلة')).toHaveValue('محمد')
    // Login is fixed after creation; password and role picker are create-only.
    expect(within(dialog).getByLabelText('اسم الدخول')).toBeDisabled()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('كلمة المرور الأولية')).not.toBeInTheDocument()
  })

  it('submits the update with the loaded rowVersion, closes the dialog and stays on the page', async () => {
    const user = userEvent.setup()
    const receivedBodies: unknown[] = []
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        okJson(
          createUserDetail({
            id: USER_ID,
            email: 'seeded.user@eiams.local',
            firstName: 'أحمد',
            lastName: 'محمد',
            rowVersion: 7,
          }),
        ),
      ),
      http.put(`${API_BASE_URL}/admin/users/${USER_ID}`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson(null)
      }),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    await user.click(await screen.findByRole('button', { name: 'تعديل' }))
    const dialog = await screen.findByRole('dialog')
    const email = within(dialog).getByLabelText('البريد الإلكتروني')
    await user.clear(email)
    await user.type(email, 'edited.user@eiams.local')
    await user.click(within(dialog).getByRole('button', { name: 'حفظ التعديلات' }))

    // Red-sensitive on the exact body: the update carries ONLY the intended
    // metadata and the version the detail read actually loaded (7) - no
    // username, password, role or scope, and never a hardcoded/zero version.
    await waitFor(() =>
      expect(receivedBodies).toEqual([
        {
          email: 'edited.user@eiams.local',
          firstName: 'أحمد',
          lastName: 'محمد',
          expectedRowVersion: 7,
        },
      ]),
    )
    expect(toast.success).toHaveBeenCalledWith({ title: 'تم حفظ تعديلات المستخدم.' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'تفاصيل المستخدم' })).toBeInTheDocument()
  })

  it('keeps the dialog open on a stale-version rejection without reporting success', async () => {
    const user = userEvent.setup()
    seedEnterpriseAssignment()
    server.use(
      http.get(`${API_BASE_URL}/employees`, () => okPageJson([])),
      http.put(`${API_BASE_URL}/admin/users/${USER_ID}`, () =>
        errJson(409, { code: 'USERS_ROW_VERSION_MISMATCH' }),
      ),
    )

    render(<UserDetailPage />, { wrapper: PageWrapper })

    await user.click(await screen.findByRole('button', { name: 'تعديل' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'حفظ التعديلات' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    // The conflict is explained for THIS entity, not with the shared fallback text.
    expect(toast.error).toHaveBeenCalledWith({
      title: expect.any(String),
      description:
        'تغيّرت بيانات هذا المستخدم على الخادم. أعد تحميل تفاصيل المستخدم ثم أعد التعديل.',
    })
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // A rejection leaves the dialog open, so the page behind it is inert; close
    // it before checking that no navigation to the users list happened.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'إلغاء' }))
    expect(screen.getByRole('heading', { name: 'تفاصيل المستخدم' })).toBeInTheDocument()
    expect(screen.queryByText('قائمة المستخدمين')).not.toBeInTheDocument()
  })

  it('does not offer the edit action to a viewer without admin.user.manage', async () => {
    permissions.canManage = false
    seedEnterpriseAssignment()
    server.use(http.get(`${API_BASE_URL}/employees`, () => okPageJson([])))
    render(<UserDetailPage />, { wrapper: PageWrapper })

    expect(await screen.findByRole('heading', { name: 'تفاصيل المستخدم' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'تعديل' })).not.toBeInTheDocument()
  })
})
