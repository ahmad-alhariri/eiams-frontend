import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { server } from '@/test/msw/server'
import InventoryBalanceReconciliationPage from './inventory-balance-reconciliation-page'

const activeScope = vi.hoisted(() => ({
  value: { kind: 'enterprise' as const } as
    { kind: 'enterprise' } | { kind: 'warehouse'; id: string },
}))

vi.mock('@/modules/auth/hooks/use-permission', () => ({
  usePermission: () => ({
    has: (code: string) =>
      code === 'inventory.balance.verify' || code === 'inventory.balance.repair',
    hasAll: (codes: readonly string[]) =>
      codes.every(
        (code) => code === 'inventory.balance.verify' || code === 'inventory.balance.repair',
      ),
    hasAny: () => false,
  }),
}))
vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.value }),
}))
vi.mock('@/shared/scopes/use-scoped-warehouse-selector', () => ({
  useScopedWarehouseSelector: () => ({
    scopeReady: true,
    loadOptions: async () => [
      { value: '00000000-0000-4000-8000-000000000001', label: 'المستودع المركزي' },
    ],
  }),
}))
vi.mock('@/shared/scopes/use-scoped-material-selector', () => ({
  useScopedMaterialSelector: () => ({
    scopeReady: true,
    loadOptions: async () => [{ value: materialId, label: 'حاسوب مكتبي' }],
  }),
}))

const base = '/api/v1'
const warehouseId = '00000000-0000-4000-8000-000000000001'
const materialId = '00000000-0000-4000-8000-000000000002'
const rows = [
  {
    warehouseId,
    warehouseCode: 'WH-01',
    warehouseName: 'المستودع المركزي',
    materialId,
    materialCode: 'MAT-01',
    materialNameAr: 'حاسوب مكتبي',
    kind: 'Drifted',
    balanceId: '00000000-0000-4000-8000-000000000003',
    cachedQuantity: 12,
    ledgerQuantity: 10,
    difference: -2,
    movementCount: 3,
    balanceRowVersion: 4,
    lastMovementPostedAtUtc: '2026-12-14T12:00:00Z',
  },
  {
    warehouseId,
    warehouseCode: 'WH-01',
    warehouseName: 'المستودع المركزي',
    materialId: '00000000-0000-4000-8000-000000000004',
    materialCode: 'MAT-02',
    materialNameAr: 'طابعة',
    kind: 'NegativeLedgerSum',
    balanceId: null,
    cachedQuantity: null,
    ledgerQuantity: -1,
    difference: -1,
    movementCount: 1,
    balanceRowVersion: null,
    lastMovementPostedAtUtc: null,
  },
]
const pagePayload = {
  items: rows,
  page: 1,
  pageSize: 25,
  totalItems: 2,
  totalPages: 1,
  summary: {
    totalKeysCompared: 3,
    matchedCount: 1,
    mismatchCount: 2,
    negativeLedgerSumCount: 1,
    orphanZeroCount: 0,
  },
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function Wrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open')
  }
  URL.createObjectURL = vi.fn(() => 'blob:mock')
  URL.revokeObjectURL = vi.fn()
  HTMLAnchorElement.prototype.click = vi.fn()
})

afterEach(() => {
  server.resetHandlers()
  activeScope.value = { kind: 'enterprise' }
})

describe('InventoryBalanceReconciliationPage', () => {
  it('previews and submits only authorized eligible selection with exact server preview values', async () => {
    const user = userEvent.setup()
    let payload: Record<string, unknown> | undefined
    server.use(
      http.get(`${base}/inventory/balances/mismatches`, () =>
        HttpResponse.json({ success: true, data: pagePayload }),
      ),
      http.post(`${base}/inventory/balances/repair`, async ({ request }) => {
        payload = (await request.json()) as Record<string, unknown>
        return HttpResponse.json({
          success: true,
          data: {
            items: [
              { warehouseId, materialId, beforeQuantity: 12, afterQuantity: 10, rowVersion: 5 },
            ],
          },
        })
      }),
    )
    render(<InventoryBalanceReconciliationPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('اختلاف في الرصيد المحفوظ')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'مراجعة الإصلاح' })).not.toBeInTheDocument()
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    await screen.findByText('اختلاف في الرصيد المحفوظ')
    expect(await screen.findByRole('button', { name: 'مراجعة الإصلاح' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: /حاسوب مكتبي/ })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: /طابعة/ })).toBeDisabled()
    const selectEligible = screen.getByRole('checkbox', {
      name: 'تحديد عناصر الصفحة القابلة للإصلاح',
    })
    await user.click(selectEligible)
    expect(selectEligible).toBeChecked()
    expect(screen.getByText('المحدد: 1 من 200')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /طابعة/ })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'مراجعة الإصلاح' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText(/ستُحدّث 1 صفوف في مستودع واحد/)).toBeInTheDocument()
    await user.type(screen.getByLabelText(/سبب الإصلاح/), 'مراجعة سجل الحركات')
    await user.click(screen.getByRole('button', { name: 'تأكيد الإصلاح' }))

    await waitFor(() => expect(payload).toBeDefined())
    expect(payload).toEqual({
      items: [
        {
          warehouseId,
          materialId,
          kind: 'Drifted',
          expectedCachedQuantity: 12,
          expectedRowVersion: 4,
          expectedLedgerQuantity: 10,
        },
      ],
      reason: 'مراجعة سجل الحركات',
      confirmed: true,
    })
    expect(await screen.findByRole('status')).toHaveTextContent('اكتمل إصلاح الأرصدة')
  })

  it('clears selection and does not automatically retry a stale repair', async () => {
    const user = userEvent.setup()
    let repairs = 0
    server.use(
      http.get(`${base}/inventory/balances/mismatches`, () =>
        HttpResponse.json({ success: true, data: pagePayload }),
      ),
      http.post(`${base}/inventory/balances/repair`, () => {
        repairs += 1
        return HttpResponse.json(
          {
            success: false,
            error: { code: 'INVENTORY_BALANCES_REPAIR_STALE_PREVIEW', title: 'Conflict' },
          },
          { status: 409 },
        )
      }),
    )
    render(<InventoryBalanceReconciliationPage />, { wrapper: createWrapper() })
    await screen.findByText('اختلاف في الرصيد المحفوظ')
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المادة' }), 'حاسوب')
    await user.click(await screen.findByRole('option', { name: 'حاسوب مكتبي' }))
    await screen.findByRole('checkbox', { name: /حاسوب مكتبي/ })
    await user.click(screen.getByRole('checkbox', { name: /حاسوب مكتبي/ }))
    await user.click(screen.getByRole('button', { name: 'مراجعة الإصلاح' }))
    await user.type(screen.getByLabelText(/سبب الإصلاح/), 'سبب موثق')
    await user.click(screen.getByRole('button', { name: 'تأكيد الإصلاح' }))

    expect(await screen.findByText(/أصبحت المعاينة قديمة/)).toBeInTheDocument()
    expect(repairs).toBe(1)
    expect(screen.getByRole('checkbox', { name: /حاسوب مكتبي/ })).not.toBeChecked()
  })

  it('discards old filters, selection, reason and confirmation when active scope changes', async () => {
    const user = userEvent.setup()
    let repairCalls = 0
    const previewQueries: Record<string, string>[] = []
    server.use(
      http.get(`${base}/inventory/balances/mismatches`, ({ request }) => {
        previewQueries.push(Object.fromEntries(new URL(request.url).searchParams))
        return HttpResponse.json({ success: true, data: pagePayload })
      }),
      http.post(`${base}/inventory/balances/repair`, () => {
        repairCalls += 1
        return HttpResponse.json({ success: true, data: { items: [] } })
      }),
    )
    const { rerender } = render(<InventoryBalanceReconciliationPage />, {
      wrapper: createWrapper(),
    })
    await screen.findByText('اختلاف في الرصيد المحفوظ')
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المادة' }), 'حاسوب')
    await user.click(await screen.findByRole('option', { name: 'حاسوب مكتبي' }))
    await screen.findByRole('checkbox', { name: /حاسوب مكتبي/ })
    await user.click(screen.getByRole('checkbox', { name: /حاسوب مكتبي/ }))
    await user.click(screen.getByRole('button', { name: 'مراجعة الإصلاح' }))
    await user.type(screen.getByLabelText(/سبب الإصلاح/), 'لا يُرسل بعد تبديل النطاق')
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    activeScope.value = { kind: 'warehouse', id: '00000000-0000-4000-8000-000000000099' }
    rerender(<InventoryBalanceReconciliationPage />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/سبب الإصلاح/)).not.toBeInTheDocument()
    expect(screen.getByText(/اختر مستودعاً محدداً/)).toBeInTheDocument()
    await screen.findByText('اختلاف في الرصيد المحفوظ')
    expect(repairCalls).toBe(0)
    expect(
      previewQueries.some((query) => !('warehouseId' in query) && !('materialId' in query)),
    ).toBe(true)
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    await screen.findByRole('checkbox', { name: /حاسوب مكتبي/ })
    expect(screen.getByText('المحدد: 0 من 200')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /حاسوب مكتبي/ })).not.toBeChecked()
  })

  it('keeps select-all unchecked and disabled when the page has no repairable rows', async () => {
    const user = userEvent.setup()
    server.use(
      http.get(`${base}/inventory/balances/mismatches`, () =>
        HttpResponse.json({
          success: true,
          data: { ...pagePayload, items: [rows[1]], totalItems: 1 },
        }),
      ),
    )
    render(<InventoryBalanceReconciliationPage />, { wrapper: createWrapper() })
    await screen.findByText('مجموع الحركات سالب — غير قابل للإصلاح')
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    const selectEligible = await screen.findByRole('checkbox', {
      name: 'تحديد عناصر الصفحة القابلة للإصلاح',
    })
    expect(selectEligible).not.toBeChecked()
    expect(selectEligible).toBeDisabled()
  })

  it('uses the same warehouse and material filters for preview and CSV export', async () => {
    const user = userEvent.setup()
    let exportQuery: Record<string, string> | undefined
    const previewQueries: Record<string, string>[] = []
    server.use(
      http.get(`${base}/inventory/balances/mismatches`, ({ request }) => {
        previewQueries.push(Object.fromEntries(new URL(request.url).searchParams))
        return HttpResponse.json({ success: true, data: pagePayload })
      }),
      http.get(`${base}/inventory/balances/mismatches/export`, ({ request }) => {
        exportQuery = Object.fromEntries(new URL(request.url).searchParams)
        return new HttpResponse('csv', { headers: { 'Content-Type': 'text/csv' } })
      }),
    )
    render(<InventoryBalanceReconciliationPage />, { wrapper: createWrapper() })
    await screen.findByText('اختلاف في الرصيد المحفوظ')
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المستودع' }), 'مستودع')
    await user.click(await screen.findByRole('option', { name: 'المستودع المركزي' }))
    await user.type(screen.getByRole('combobox', { name: 'تصفية حسب المادة' }), 'حاسوب')
    await user.click(await screen.findByRole('option', { name: 'حاسوب مكتبي' }))
    await user.click(screen.getByRole('button', { name: /تنزيل CSV/ }))
    await waitFor(() => {
      expect(previewQueries).toContainEqual({
        warehouseId,
        materialId,
        page: '1',
        pageSize: '25',
      })
      expect(exportQuery).toEqual({ warehouseId, materialId, format: 'csv' })
    })
  })
})
