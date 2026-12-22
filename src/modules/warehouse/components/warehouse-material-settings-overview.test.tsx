import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import type { WarehouseMaterialSetting } from '@/modules/warehouse/types/warehouse.api-types'
import { Toaster } from '@/shared/ui/toaster'
import { createWarehouseMaterialSetting, fixtureUuid } from '@/test/msw/factories'
import { errJson, okPageJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

const activeScope = vi.hoisted(() => ({ key: { kind: 'enterprise' as const } }))
vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))
vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) => code === 'warehouse.manage',
  }),
}))

import { WarehouseMaterialSettingsOverview } from './warehouse-material-settings-overview'

const API_BASE_URL = '/api/v1'
const WAREHOUSE_ID = fixtureUuid(30)
const SETTING_ID = fixtureUuid(72)

function existingSetting(): WarehouseMaterialSetting {
  return createWarehouseMaterialSetting({
    id: SETTING_ID,
    warehouseId: WAREHOUSE_ID,
    materialId: fixtureUuid(62),
    materialCode: 'INK-001',
    materialNameAr: 'حبر أسود',
    minQuantity: 2,
    maxQuantity: 10,
    status: 'Active',
  })
}

function settingsHandler(items: readonly WarehouseMaterialSetting[]) {
  return http.get(`${API_BASE_URL}/warehouses/${WAREHOUSE_ID}/material-settings`, () =>
    okPageJson(items, {
      page: 1,
      pageSize: 10,
      totalCount: items.length,
      totalPages: items.length === 0 ? 0 : 1,
    }),
  )
}

function updateHandler(respond: () => Response) {
  return http.put(`${API_BASE_URL}/warehouse-material-settings/${SETTING_ID}`, () => respond())
}

// While the editor dialog plays its exit animation after a successful save,
// Base UI keeps the popup mounted for a frame with the setting already cleared,
// so the create-mode material picker mounts and reads the catalog. Answer it
// instead of leaving an unhandled request in the run.
function materialsHandler() {
  return http.get(`${API_BASE_URL}/catalog/materials`, () => okPageJson([]))
}

function renderOverview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function Wrapper({ children }: PropsWithChildren) {
    return (
      <>
        <Toaster />
        <MemoryRouter>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </MemoryRouter>
      </>
    )
  }
  return render(<WarehouseMaterialSettingsOverview warehouseId={WAREHOUSE_ID} />, {
    wrapper: Wrapper,
  })
}

// The Toaster renders its toasts with role="dialog" too, so every assertion
// about the editor is scoped by the dialog's own title.
const EDITOR_DIALOG = { name: 'تعديل إعداد المادة' } as const

async function openEditDialog() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'تعديل إعداد حبر أسود' }))
  const dialog = await screen.findByRole('dialog', EDITOR_DIALOG)
  return { dialog, user }
}

async function setMinQuantity(
  dialog: HTMLElement,
  user: ReturnType<typeof userEvent.setup>,
  value: string,
) {
  const input = within(dialog).getByLabelText('الحد الأدنى')
  await user.clear(input)
  await user.type(input, value)
}

async function confirmSave(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: 'حفظ الإعداد' }))
  const alertDialog = await screen.findByRole('alertdialog', {
    name: 'تأكيد حفظ إعداد المادة',
  })
  fireEvent.click(within(alertDialog).getByRole('button', { name: 'حفظ الإعداد' }))
}

describe('WarehouseMaterialSettingsOverview', () => {
  it('closes the editor dialog after a successful save', async () => {
    let updateRequests = 0
    server.use(
      settingsHandler([existingSetting()]),
      materialsHandler(),
      updateHandler(() => {
        updateRequests += 1
        return new Response(null, { status: 200 })
      }),
    )

    renderOverview()

    const { dialog, user } = await openEditDialog()
    expect(within(dialog).getByText('تعديل إعداد المادة')).toBeInTheDocument()
    await setMinQuantity(dialog, user, '5')
    await confirmSave(dialog)

    await waitFor(() => expect(updateRequests).toBe(1))
    // The parent owns the dialog's open state: after the editor reports a
    // successful save, the dialog must actually unmount, not just lose the
    // edited setting while `isEditorOpen` stays true. A half-closed parent
    // leaves the SAME dialog on screen re-rendered in create mode, so both
    // titles must be gone (and with them the form's submit button).
    await waitFor(() => {
      expect(screen.queryByText('تعديل إعداد المادة')).not.toBeInTheDocument()
      expect(screen.queryByText('إضافة إعداد مادة')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'حفظ الإعداد' })).not.toBeInTheDocument()
    })
  })

  it('keeps the editor dialog open with the server field error when the save is rejected (400)', async () => {
    let updateRequests = 0
    server.use(
      settingsHandler([existingSetting()]),
      updateHandler(() => {
        updateRequests += 1
        return errJson(400, {
          code: 'REQUEST_VALIDATION_FAILED',
          details: { minQuantity: ['The value must be a number.'] },
        })
      }),
    )

    renderOverview()

    const { dialog, user } = await openEditDialog()
    await setMinQuantity(dialog, user, '5')
    await confirmSave(dialog)

    await waitFor(() => expect(updateRequests).toBe(1))
    // A failed save must leave the form open so the user can correct the input.
    const stillOpen = screen.getByRole('dialog', EDITOR_DIALOG)
    expect(
      await within(stillOpen).findByText('تعذر تنفيذ الطلب. راجع البيانات المدخلة.'),
    ).toBeInTheDocument()
  })

  it('keeps the editor dialog open when the save conflicts (409)', async () => {
    let updateRequests = 0
    server.use(
      settingsHandler([existingSetting()]),
      updateHandler(() => {
        updateRequests += 1
        return errJson(409, { code: 'RESOURCE_CONFLICT' })
      }),
    )

    renderOverview()

    const { dialog, user } = await openEditDialog()
    await setMinQuantity(dialog, user, '5')
    await confirmSave(dialog)

    await waitFor(() => expect(updateRequests).toBe(1))
    expect(screen.getByRole('dialog', EDITOR_DIALOG)).toBeInTheDocument()
    // The toast title also lands in the Toaster's aria-live region, so the
    // assertion is on presence rather than a single element.
    expect(
      (await screen.findAllByText('تعارض في البيانات. راجع القيم المدخلة.')).length,
    ).toBeGreaterThan(0)
  })
})
