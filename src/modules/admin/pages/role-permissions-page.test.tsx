import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { http } from 'msw'

import { ROLE_STALE_VERSION_MESSAGE_AR } from '@/modules/admin/schemas/role-permissions.schemas'
import { ROLE_SCOPE_TYPE_LABELS_AR, type RoleScopeType } from '@/shared/types/scope.types'
import { toast } from '@/shared/ui/toast-manager'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import {
  createPermissionCatalogEntry,
  createRoleProjection,
  createSession,
} from '@/test/msw/factories'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({ key: { kind: 'enterprise' as const } }))
const permissions = vi.hoisted(() => ({ canManage: false }))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import RolePermissionsPage from './role-permissions-page'

const API_BASE_URL = '/api/v1'
const ROLE_ID = '00000000-0000-4000-8000-000000000014'

const ALL_SCOPE_TYPES: readonly RoleScopeType[] = ['Enterprise', 'Site', 'Warehouse']
const ALL_SCOPE_LABELS_AR = ALL_SCOPE_TYPES.map(
  (scopeType) => ROLE_SCOPE_TYPE_LABELS_AR[scopeType],
).join('، ')

function PageWrapper({ children }: PropsWithChildren) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(
    authSessionQueryKey,
    createSession({
      permissionCodes: permissions.canManage
        ? ['admin.role.view', 'admin.role.manage']
        : ['admin.role.view'],
    }),
  )
  return (
    <MemoryRouter initialEntries={[`/admin/roles/${ROLE_ID}`]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/admin/roles/:roleId" element={children} />
          <Route path="/admin/roles" element={<p>قائمة الأدوار</p>} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>
  )
}

afterEach(() => {
  permissions.canManage = false
})

describe('RolePermissionsPage', () => {
  it('keeps the contract catalog visible but hides replacement controls without admin.role.manage', async () => {
    const role = createRoleProjection({ id: ROLE_ID, permissionCodes: ['admin.role.view'] })
    const viewPermission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })
    const managePermission = createPermissionCatalogEntry({
      code: 'admin.role.manage',
      nameAr: 'إدارة الأدوار',
    })
    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => okJson(role)),
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission, managePermission]),
      ),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    expect(await screen.findByRole('heading', { level: 1, name: role.nameAr })).toBeInTheDocument()
    expect(screen.getByText('عرض الأدوار')).toBeInTheDocument()
    expect(screen.getByText('مُسندة')).toBeInTheDocument()
    expect(screen.getByText('غير مُسندة')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'حفظ الصلاحيات' })).not.toBeInTheDocument()
  })

  it('shows role scope types from the shared Arabic map without raw English enum names', async () => {
    const role = createRoleProjection({ id: ROLE_ID, allowedScopeTypes: ALL_SCOPE_TYPES })
    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => okJson(role)),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([])),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    const scopeValue = await screen.findByText(ALL_SCOPE_LABELS_AR)
    expect(scopeValue).toBeInTheDocument()
    expect(scopeValue).not.toHaveTextContent(/Enterprise|Site|Warehouse/u)
  })

  it('explains a non-grantable row with shared Arabic scope names and keeps it disabled', async () => {
    permissions.canManage = true
    const role = createRoleProjection({
      id: ROLE_ID,
      allowedScopeTypes: ['Warehouse'],
      permissionCodes: [],
    })
    const siteOnly = createPermissionCatalogEntry({
      code: 'site.only',
      nameAr: 'صلاحية الموقع فقط',
      allowedScopeTypes: ['Site'],
    })
    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => okJson(role)),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([siteOnly])),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    const reason = await screen.findByText(/لا يمكن إسنادها لهذا الدور/u)
    expect(reason).toHaveTextContent(ROLE_SCOPE_TYPE_LABELS_AR.Site)
    expect(reason).not.toHaveTextContent(/Enterprise|Site|Warehouse/u)
    expect(screen.getByRole('checkbox', { name: 'صلاحية الموقع فقط' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
  })

  it('confirms and sends the complete contract replacement including the current rowVersion', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view'],
      rowVersion: 7,
    })
    const viewPermission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })
    const managePermission = createPermissionCatalogEntry({
      code: 'admin.role.manage',
      nameAr: 'إدارة الأدوار',
    })
    const receivedBodies: unknown[] = []
    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => okJson(role)),
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission, managePermission]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson({
          ...role,
          permissionCodes: ['admin.role.view', 'admin.role.manage'],
        })
      }),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    const manageCheckbox = (await screen.findAllByRole('checkbox'))[1]
    if (manageCheckbox === undefined) throw new Error('لم يظهر مربع صلاحية الإدارة.')
    expect(manageCheckbox).toHaveAccessibleName('إدارة الأدوار')
    await user.click(manageCheckbox)
    await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }))
    const confirmation = screen.getByRole('alertdialog', { name: 'تأكيد حفظ صلاحيات الدور' })
    await user.click(within(confirmation).getByRole('button', { name: 'حفظ الصلاحيات' }))

    await waitFor(() =>
      expect(receivedBodies).toEqual([
        {
          permissionCodes: ['admin.role.view', 'admin.role.manage'],
          expectedRowVersion: 7,
        },
      ]),
    )
  })

  it('keeps the selected matrix and maps a contract field error inline', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const role = createRoleProjection({ id: ROLE_ID, permissionCodes: ['admin.role.view'] })
    const viewPermission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })
    const managePermission = createPermissionCatalogEntry({
      code: 'admin.role.manage',
      nameAr: 'إدارة الأدوار',
    })
    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => okJson(role)),
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission, managePermission]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, () =>
        errJson(422, {
          code: 'ROLES_NAME_NOT_UNIQUE',
          message: 'Role name is not unique.',
          details: { permissionCodes: ['not allowed'] },
        }),
      ),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    const manageCheckbox = (await screen.findAllByRole('checkbox'))[1]
    if (manageCheckbox === undefined) throw new Error('لم يظهر مربع صلاحية الإدارة.')
    expect(manageCheckbox).toHaveAccessibleName('إدارة الأدوار')
    await user.click(manageCheckbox)
    await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }))
    await user.click(
      within(screen.getByRole('alertdialog', { name: 'تأكيد حفظ صلاحيات الدور' })).getByRole(
        'button',
        { name: 'حفظ الصلاحيات' },
      ),
    )

    expect(await screen.findByText('اسم الدور مستخدم مسبقاً.')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'إدارة الأدوار' })).toBeChecked()
  })

  it('explains a stale version with role-specific guidance, reloads the role and keeps the selection', async () => {
    permissions.canManage = true
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view'],
      rowVersion: 7,
    })
    const viewPermission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })
    const managePermission = createPermissionCatalogEntry({
      code: 'admin.role.manage',
      nameAr: 'إدارة الأدوار',
    })
    let roleLoads = 0
    let saveAttempts = 0
    const errorSpy = vi.spyOn(toast, 'error')

    server.use(
      http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () => {
        roleLoads += 1
        return okJson(role)
      }),
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission, managePermission]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, () => {
        saveAttempts += 1
        return errJson(409, {
          code: 'ROLES_ROW_VERSION_MISMATCH',
          message: 'Role version mismatch.',
        })
      }),
    )

    render(<RolePermissionsPage />, { wrapper: PageWrapper })

    const manageCheckbox = (await screen.findAllByRole('checkbox'))[1]
    if (manageCheckbox === undefined) throw new Error('لم يظهر مربع صلاحية الإدارة.')
    await user.click(manageCheckbox)
    await user.click(screen.getByRole('button', { name: 'حفظ الصلاحيات' }))
    await user.click(
      within(screen.getByRole('alertdialog', { name: 'تأكيد حفظ صلاحيات الدور' })).getByRole(
        'button',
        { name: 'حفظ الصلاحيات' },
      ),
    )

    await waitFor(() => expect(saveAttempts).toBe(1))
    // Both the hook report and the recovery branch carry the entity-specific
    // guidance — the generic shared fallback never reaches this stale path.
    await waitFor(() => {
      expect(errorSpy.mock.calls.length).toBeGreaterThan(0)
      expect(
        errorSpy.mock.calls.every(
          ([options]) => options.description === ROLE_STALE_VERSION_MESSAGE_AR,
        ),
      ).toBe(true)
    })
    // Recovery is unchanged: reload once, replay nothing, keep the chosen matrix.
    await waitFor(() => expect(roleLoads).toBeGreaterThan(1))
    expect(screen.getByRole('checkbox', { name: 'إدارة الأدوار' })).toBeChecked()
    expect(screen.getByRole('heading', { level: 1, name: role.nameAr })).toBeInTheDocument()
    errorSpy.mockRestore()
  })
})
