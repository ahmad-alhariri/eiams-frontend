import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { okPageJson } from '@/test/msw/envelope'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import { ROLE_SCOPE_TYPE_LABELS_AR, type RoleScopeType } from '@/shared/types/scope.types'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import {
  createPermissionCatalogEntry,
  createRoleProjection,
  createSession,
} from '@/test/msw/factories'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import RolesCatalogPage from './roles-catalog-page'

const API_BASE_URL = '/api/v1'

const ALL_SCOPE_TYPES: readonly RoleScopeType[] = ['Enterprise', 'Site', 'Warehouse']
const ALL_SCOPE_LABELS_AR = ALL_SCOPE_TYPES.map(
  (scopeType) => ROLE_SCOPE_TYPE_LABELS_AR[scopeType],
).join('، ')

function createWrapper(permissionCodes?: readonly string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (permissionCodes !== undefined) {
    client.setQueryData(authSessionQueryKey, createSession({ permissionCodes }))
  }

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

describe('RolesCatalogPage', () => {
  it('renders contract-backed roles and the permission catalog as a read-only Arabic surface', async () => {
    const role = createRoleProjection({ permissionCodes: ['admin.role.view', 'admin.role.manage'] })
    const permission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })

    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([role])),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([permission])),
    )

    render(<RolesCatalogPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'الأدوار والصلاحيات' }),
    ).toBeInTheDocument()
    expect(await screen.findByText(role.nameAr)).toBeInTheDocument()
    expect(screen.getByText(role.name)).toBeInTheDocument()
    // The count goes through the shared number formatter: Arabic-Indic digits,
    // like every other count in the app — never Latin digits.
    expect(screen.getByText('٢ صلاحية')).toBeInTheDocument()
    expect(screen.queryByText('2 صلاحية')).not.toBeInTheDocument()
    expect(await screen.findByText(permission.nameAr)).toBeInTheDocument()
    expect(screen.getByText(permission.code)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /إضافة|تعديل|حفظ/ })).not.toBeInTheDocument()
  })

  it('describes the role list by permission count without claiming a role status is shown', async () => {
    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([])),
    )

    render(<RolesCatalogPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByText('تعرض القائمة عدد الصلاحيات المسندة إلى كل دور.'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/حالة كل دور/)).not.toBeInTheDocument()
  })

  it('renders role assignment scopes from the shared Arabic map without raw English enum names', async () => {
    const role = createRoleProjection({ allowedScopeTypes: ALL_SCOPE_TYPES })
    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([role])),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([])),
    )

    render(<RolesCatalogPage />, { wrapper: createWrapper() })

    const scopeCell = await screen.findByText(ALL_SCOPE_LABELS_AR)
    expect(scopeCell).toBeInTheDocument()
    expect(scopeCell).not.toHaveTextContent(/Enterprise|Site|Warehouse/u)
  })

  it('retries a failed roles request from the Arabic error state without affecting the permission catalog', async () => {
    let roleAttempts = 0
    const permission = createPermissionCatalogEntry()

    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => {
        roleAttempts += 1
        return roleAttempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([createRoleProjection()])
      }),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([permission])),
    )

    render(<RolesCatalogPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تعذّر تحميل الأدوار' })).toBeInTheDocument()
    expect(screen.getByText(permission.nameAr)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))

    await waitFor(() => expect(roleAttempts).toBe(2))
    expect(await screen.findByText('مدير النظام')).toBeInTheDocument()
  })

  it('renders independent Arabic empty states for both catalog resources', async () => {
    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([])),
      http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([])),
    )

    render(<RolesCatalogPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'لا توجد أدوار' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'لا توجد صلاحيات' })).toBeInTheDocument()
  })

  it('opens the role permission matrix prefilled from the row action for admin.role.manage holders', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({ permissionCodes: ['admin.role.view'] })
    const viewPermission = createPermissionCatalogEntry({
      code: 'admin.role.view',
      nameAr: 'عرض الأدوار',
    })
    const managePermission = createPermissionCatalogEntry({
      id: '00000000-0000-4000-8000-0000000000d1',
      code: 'admin.role.manage',
      nameAr: 'إدارة الأدوار',
    })

    server.use(
      http.get(`${API_BASE_URL}/admin/roles`, () => okPageJson([role])),
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission, managePermission]),
      ),
    )

    render(<RolesCatalogPage />, {
      wrapper: createWrapper(['admin.role.view', 'admin.role.manage']),
    })

    await user.click(await screen.findByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('تعديل صلاحيات الدور')).toBeInTheDocument()
    expect(await within(dialog).findByRole('checkbox', { name: 'عرض الأدوار' })).toBeChecked()
    expect(within(dialog).getByRole('checkbox', { name: 'إدارة الأدوار' })).not.toBeChecked()
  })
})
