import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { useState, type PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RolePermissionDialog } from '@/modules/admin/components/role-permission-dialog'
import { ROLE_STALE_VERSION_MESSAGE_AR } from '@/modules/admin/schemas/role-permissions.schemas'
import { createPermissionCatalogEntry, createRoleProjection } from '@/test/msw/factories'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'
import { toast } from '@/shared/ui/toast-manager'
import type { RoleProjection } from '@/modules/admin/types/role.types'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const API_BASE_URL = '/api/v1'
const ROLE_ID = '00000000-0000-4000-8000-000000000014'

const viewPermission = () =>
  createPermissionCatalogEntry({ code: 'admin.role.view', nameAr: 'عرض الأدوار' })
const managePermission = () =>
  createPermissionCatalogEntry({
    id: '00000000-0000-4000-8000-0000000000d1',
    code: 'admin.role.manage',
    nameAr: 'إدارة الأدوار',
    descriptionAr: null,
  })

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

/** Mirrors the roles catalog wiring: a row action opens the matrix dialog. */
function DialogHost({ role }: { role: RoleProjection }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        {`تعديل صلاحيات ${role.nameAr}`}
      </button>
      <RolePermissionDialog
        role={open ? role : null}
        open={open}
        onOpenChange={setOpen}
        canManage
      />
    </div>
  )
}

/** Accepts the same confirmation the full role-permissions page requires before saving. */
async function confirmSave(user: ReturnType<typeof userEvent.setup>) {
  const confirmation = await screen.findByRole('alertdialog', {
    name: 'تأكيد حفظ صلاحيات الدور',
  })
  await user.click(within(confirmation).getByRole('button', { name: 'حفظ الصلاحيات' }))
}

beforeEach(() => {
  // The dialog owns a reloadable role query for stale-version recovery, exactly as the
  // full page does. Keep it satisfied so only the behaviour under test varies per case.
  server.use(
    http.get(`${API_BASE_URL}/admin/roles/${ROLE_ID}`, () =>
      okJson(createRoleProjection({ id: ROLE_ID })),
    ),
  )
})

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('RolePermissionDialog', () => {
  it('renders no matrix and replaces nothing when the parent denies admin.role.manage', async () => {
    let replaced = false
    server.use(
      http.put(`${API_BASE_URL}/roles/${ROLE_ID}/permissions`, () => {
        replaced = true
        return okJson({}, { status: 204 })
      }),
    )
    const role = createRoleProjection({ id: ROLE_ID, permissionCodes: ['admin.role.view'] })

    // The gate is EXPLICIT: the parent resolves `admin.role.manage` and passes
    // it down. Without it the matrix is not reachable and nothing is written.
    render(<RolePermissionDialog role={role} open onOpenChange={vi.fn()} canManage={false} />, {
      wrapper: createWrapper(),
    })

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'حفظ الصلاحيات' })).not.toBeInTheDocument()
    expect(replaced).toBe(false)
  })

  it('opens prefilled with the assigned codes and replaces the complete contract role on save', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view'],
      rowVersion: 7,
    })
    const receivedBodies: unknown[] = []

    server.use(
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission(), managePermission()]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson({
          ...role,
          permissionCodes: ['admin.role.view', 'admin.role.manage'],
          rowVersion: 8,
        })
      }),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('تعديل صلاحيات الدور')).toBeInTheDocument()
    const assignedCheckbox = await within(dialog).findByRole('checkbox', { name: 'عرض الأدوار' })
    const manageCheckbox = within(dialog).getByRole('checkbox', { name: 'إدارة الأدوار' })
    expect(assignedCheckbox).toBeChecked()
    expect(manageCheckbox).not.toBeChecked()

    await user.click(manageCheckbox)
    expect(manageCheckbox).toBeChecked()

    await user.click(within(dialog).getByRole('button', { name: 'حفظ الصلاحيات' }))
    await confirmSave(user)

    await waitFor(() =>
      expect(receivedBodies).toEqual([
        {
          permissionCodes: ['admin.role.view', 'admin.role.manage'],
          expectedRowVersion: 7,
        },
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('unassigns a permission by sending the reduced code list', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view', 'admin.role.manage'],
      rowVersion: 3,
    })
    const receivedBodies: unknown[] = []

    server.use(
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission(), managePermission()]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, async ({ request }) => {
        receivedBodies.push(await request.json())
        return okJson({ ...role, permissionCodes: ['admin.role.view'], rowVersion: 4 })
      }),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('checkbox', { name: 'إدارة الأدوار' }))
    await user.click(within(dialog).getByRole('button', { name: 'حفظ الصلاحيات' }))
    await confirmSave(user)

    await waitFor(() =>
      expect(receivedBodies).toEqual([
        {
          permissionCodes: ['admin.role.view'],
          expectedRowVersion: 3,
        },
      ]),
    )
  })

  it('keeps the catalog error state actionable instead of offering an unsafe save', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({ id: ROLE_ID })
    let attempts = 0

    server.use(
      http.get(`${API_BASE_URL}/admin/permissions`, () => {
        attempts += 1
        return attempts === 1
          ? new HttpResponse(null, { status: 500 })
          : okPageJson([viewPermission()])
      }),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })

    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))
    const dialog = await screen.findByRole('dialog')

    expect(
      await within(dialog).findByRole('heading', { name: 'تعذّر تحميل كتالوج الصلاحيات' }),
    ).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'حفظ الصلاحيات' })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'إعادة المحاولة' }))

    expect(await within(dialog).findByRole('checkbox', { name: 'عرض الأدوار' })).toBeInTheDocument()
  })

  it('reports an Arabic empty catalog and maps a contract field error inline', async () => {
    const user = userEvent.setup()
    const emptyRole = createRoleProjection({ id: ROLE_ID, permissionCodes: [] })

    server.use(http.get(`${API_BASE_URL}/admin/permissions`, () => okPageJson([])))

    const { unmount } = render(<DialogHost role={emptyRole} />, { wrapper: createWrapper() })
    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${emptyRole.nameAr}` }))
    expect(await screen.findByText('لا توجد صلاحيات متاحة في الكتالوج الحالي.')).toBeInTheDocument()
    unmount()

    const role = createRoleProjection({ id: ROLE_ID, permissionCodes: ['admin.role.view'] })
    server.use(
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission(), managePermission()]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, () =>
        errJson(422, {
          code: 'ROLES_NAME_NOT_UNIQUE',
          message: 'Role name is not unique.',
          details: { permissionCodes: ['not allowed'] },
        }),
      ),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })
    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('checkbox', { name: 'إدارة الأدوار' }))
    await user.click(within(dialog).getByRole('button', { name: 'حفظ الصلاحيات' }))
    await confirmSave(user)

    expect(await within(dialog).findByText('اسم الدور مستخدم مسبقاً.')).toBeInTheDocument()
    expect(within(dialog).getByRole('checkbox', { name: 'إدارة الأدوار' })).toBeChecked()
  })

  it('requires the same Arabic confirmation as the page before replacing permissions', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view'],
      rowVersion: 7,
    })
    let saveAttempts = 0

    server.use(
      http.get(`${API_BASE_URL}/admin/permissions`, () =>
        okPageJson([viewPermission(), managePermission()]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, async () => {
        saveAttempts += 1
        return okJson({ ...role, rowVersion: 8 })
      }),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })
    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('checkbox', { name: 'إدارة الأدوار' }))
    await user.click(within(dialog).getByRole('button', { name: 'حفظ الصلاحيات' }))

    const confirmation = await screen.findByRole('alertdialog', {
      name: 'تأكيد حفظ صلاحيات الدور',
    })
    expect(
      within(confirmation).getByText(
        'سيتم استبدال قائمة صلاحيات هذا الدور بالكامل. يعيد الخادم احتساب الصلاحيات الفعلية حسب نطاق كل مستخدم.',
      ),
    ).toBeInTheDocument()
    expect(saveAttempts).toBe(0)

    await user.click(within(confirmation).getByRole('button', { name: 'إلغاء' }))

    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'تأكيد حفظ صلاحيات الدور' }),
      ).not.toBeInTheDocument(),
    )
    expect(saveAttempts).toBe(0)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('reports a stale version, reloads role data and keeps the dialog open', async () => {
    const user = userEvent.setup()
    const role = createRoleProjection({
      id: ROLE_ID,
      permissionCodes: ['admin.role.view'],
      rowVersion: 7,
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
        okPageJson([viewPermission(), managePermission()]),
      ),
      http.put(`${API_BASE_URL}/admin/roles/${ROLE_ID}/permissions`, async () => {
        saveAttempts += 1
        return errJson(409, {
          code: 'ROLES_ROW_VERSION_MISMATCH',
          message: 'Role version mismatch.',
        })
      }),
    )

    render(<DialogHost role={role} />, { wrapper: createWrapper() })
    await user.click(screen.getByRole('button', { name: `تعديل صلاحيات ${role.nameAr}` }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('checkbox', { name: 'إدارة الأدوار' }))
    await user.click(within(dialog).getByRole('button', { name: 'حفظ الصلاحيات' }))
    await confirmSave(user)

    await waitFor(() => expect(saveAttempts).toBe(1))
    await waitFor(() =>
      expect(
        errorSpy.mock.calls.some(
          ([options]) =>
            options.title === 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
        ),
      ).toBe(true),
    )
    // The role-specific guidance survives the reportApiError migration in BOTH
    // reports (the hook's and the recovery branch's), never the generic fallback.
    expect(
      errorSpy.mock.calls.every(
        ([options]) => options.description === ROLE_STALE_VERSION_MESSAGE_AR,
      ),
    ).toBe(true)
    // Only one write was attempted: a stale selection was not silently replayed, the
    // role data was reloaded, and the dialog stayed open with the user's selection.
    await waitFor(() => expect(roleLoads).toBeGreaterThan(1))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(
      within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'إدارة الأدوار' }),
    ).toBeChecked()
    errorSpy.mockRestore()
  })
})
