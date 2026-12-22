import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import CountDetailPage from './count-detail-page'
vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: { kind: 'enterprise' } }),
}))

import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import { server } from '@/test/msw/server'
import { countNameHandlers } from '@/test/msw/count-wire-fixtures'
import { countQueryKeys } from '@/modules/inventory-count/hooks/use-count-queries'
import type { ScopeCacheKey } from '@/shared/services/query-keys'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { createSessionUser, createSessionRole, createSessionScope } from '@/test/msw/factories'
import { formatDateTime } from '@/shared/utils/format'

const API_BASE_URL = '/api/v1'
const COUNT_ID = '773e4567-e89b-42d3-a456-426614174099'
const WAREHOUSE_ID = 'w1'

function sessionWith(permissionCodes: readonly string[]): SessionResponse {
  return {
    user: createSessionUser({
      firstName: '\u0645\u062F\u064A\u0631 \u0627\u0644\u062C\u0631\u062F',
    }),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [...permissionCodes],
  }
}

let startedBody: { expectedRowVersion?: number } | undefined
let cancelledBody: { expectedRowVersion?: number; reason?: string } | undefined

/** The live count detail: flat DTO, no reference number, no nested objects. */
function countDetail(rowVersion: number, status: string) {
  return {
    id: COUNT_ID,
    warehouseId: WAREHOUSE_ID,
    countType: 'Cycle',
    scopeType: 'EntireWarehouse',
    freezePolicy: 'SoftFreeze',
    status,
    rowVersion,
    plannedAtUtc: '2026-08-25T09:00:00Z',
    startedAtUtc: status === 'Planned' ? null : '2026-08-25T10:00:00Z',
    completedAtUtc: null,
    closedAtUtc: null,
    abortedAtUtc: null,
    materialDomainId: null,
    summary: { totalLines: 0, countedLines: 0, varianceLines: 0, totalAbsoluteDifference: 0 },
    settlement: { status: 'NotRequired', adjustmentId: null, adjustmentStatus: null },
  }
}

function useHandlers() {
  startedBody = undefined
  server.use(
    http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
      okJson(countDetail(1, 'Planned')),
    ),
    http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/start', async ({ request }) => {
      startedBody = (await request.json()) as { expectedRowVersion?: number }
      return okJson(countDetail(2, 'InProgress'))
    }),
    ...countNameHandlers({
      warehouses: {
        [WAREHOUSE_ID]:
          '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
      },
    }),
  )
}

/**
 * Confirms the start exactly as the start test does, then returns the inline
 * alert the refused mutation renders.
 */
async function startAndReadAlert(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('button', { name: START })
  await user.click(screen.getByRole('button', { name: START }))
  await user.click(await screen.findByRole('button', { name: START }))
  return screen.findByRole('alert')
}

function renderPage(permissionCodes: readonly string[] = ['count.view', 'count.plan']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(authSessionQueryKey, sessionWith(permissionCodes))
  const result = render(
    <MemoryRouter initialEntries={['/counts/' + COUNT_ID]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/counts/:countId" element={<CountDetailPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  )
  return { ...result, queryClient: client }
}

const SCOPE: ScopeCacheKey = { kind: 'enterprise' }
const HARD_FREEZE_LABEL = 'تجميد صارم (HardFreeze)'
const NO_FREEZE_LABEL = 'بدون تجميد (NoFreeze)'

function freezePolicyTrigger() {
  return screen.getByLabelText('السياسة')
}

async function pickFreezePolicy(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(freezePolicyTrigger())
  await user.click(await screen.findByRole('option', { name: label }))
}

async function refetchCount(queryClient: QueryClient) {
  await act(async () => {
    await queryClient.refetchQueries({
      queryKey: countQueryKeys.count(SCOPE, COUNT_ID),
      exact: true,
    })
  })
}

const START = /\u0628\u062F\u0621 \u0627\u0644\u062C\u0644\u0633\u0629/
const SPINE =
  /\u062C\u0631\u062F \u062F\u0648\u0631\u064A — \u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0643\u0627\u0645\u0644\u0627\u064B/

describe('CountDetailPage (live count detail contract)', () => {
  it('shows the planned session spine, the warehouse name and the freeze policy', async () => {
    useHandlers()
    renderPage()

    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(SPINE)
    expect(
      await screen.findByText(
        '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText('\u062A\u062C\u0645\u064A\u062F \u0645\u0631\u0646 (SoftFreeze)').length,
    ).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: START })).toBeInTheDocument()
  }, 20000)

  it('renders every session timestamp through the shared formatter, never the raw wire value', async () => {
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson({
          ...countDetail(5, 'Closed'),
          startedAtUtc: '2026-08-25T10:00:00Z',
          completedAtUtc: '2026-08-25T11:30:00Z',
          closedAtUtc: '2026-08-25T12:00:00Z',
        }),
      ),
    )
    renderPage()

    await screen.findByRole('heading', { level: 1 })

    // The raw ISO value never reaches the user (defect 2).
    for (const raw of ['2026-08-25T10:00:00Z', '2026-08-25T11:30:00Z', '2026-08-25T12:00:00Z']) {
      expect(screen.queryByText(raw)).toBeNull()
    }
    expect(screen.getByText(formatDateTime('2026-08-25T10:00:00Z'))).toBeInTheDocument()
    expect(screen.getByText(formatDateTime('2026-08-25T11:30:00Z'))).toBeInTheDocument()
    expect(screen.getByText(formatDateTime('2026-08-25T12:00:00Z'))).toBeInTheDocument()
  }, 20000)

  it('hides the start action from a keeper without count.plan', async () => {
    useHandlers()
    renderPage(['count.view', 'count.enter'])

    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: START })).toBeNull()
  }, 20000)

  it('starts the session with the count row version after confirmation', async () => {
    useHandlers()
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('button', { name: START })
    await user.click(screen.getByRole('button', { name: START }))

    const confirmButton = await screen.findByRole('button', { name: START })
    await user.click(confirmButton)

    await waitFor(
      () => {
        expect(startedBody).toBeDefined()
      },
      { timeout: 8000 },
    )

    expect(startedBody?.expectedRowVersion).toBe(1)
  }, 30000)

  it('explains an empty snapshot from the start refusal instead of blaming a competing session', async () => {
    useHandlers()
    server.use(
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/start', () =>
        errJson(400, {
          code: 'INVENTORY_COUNTS_SNAPSHOT_EMPTY',
          message: 'The count snapshot contains no lines.',
        }),
      ),
    )
    const user = userEvent.setup()
    renderPage()

    const alert = await startAndReadAlert(user)

    // The scope resolved to no lines — NOT a stock shortage: a zero balance is
    // countable and a selected material needs no prior stock, so the copy must
    // never imply a positive-balance requirement nor send the user to create stock.
    expect(alert).toHaveTextContent('لم تُلتقط أي بنود جرد لهذا النطاق')
    expect(alert).toHaveTextContent('خطّط لجلسة جديدة بنطاق مناسب')
    expect(alert).not.toHaveTextContent('رصيد موجب')
    expect(alert).not.toHaveTextContent('أضف أرصدة')
    expect(alert).not.toHaveTextContent('جلسة جرد جارية بالفعل')
    expect(alert).not.toHaveTextContent('The count snapshot contains no lines.')
  }, 30000)

  it('names a genuinely concurrent session when the start is refused with that code', async () => {
    useHandlers()
    server.use(
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/start', () =>
        errJson(409, {
          code: 'INVENTORY_COUNTS_ANOTHER_COUNT_IN_PROGRESS',
          message: 'Another inventory count is already in progress.',
        }),
      ),
    )
    const user = userEvent.setup()
    renderPage()

    const alert = await startAndReadAlert(user)

    expect(alert).toHaveTextContent('توجد جلسة جرد جارية بالفعل لنفس المستودع')
    expect(alert).not.toHaveTextContent('لم تُلتقط أي بنود جرد')
    expect(alert).not.toHaveTextContent('Another inventory count is already in progress.')
  }, 30000)

  it('falls back to governed Arabic when the start refusal code is unknown, never to wire text', async () => {
    useHandlers()
    server.use(
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/start', () =>
        errJson(500, {
          code: 'SOMETHING_UNEXPECTED',
          message: 'System.InvalidOperationException at StartCountHandler line 42',
        }),
      ),
    )
    const user = userEvent.setup()
    renderPage()

    const alert = await startAndReadAlert(user)

    expect(alert).toHaveTextContent('تعذر إتمام العملية حالياً.')
    expect(alert).not.toHaveTextContent('SOMETHING_UNEXPECTED')
    expect(alert).not.toHaveTextContent('System.InvalidOperationException')
    expect(alert).not.toHaveTextContent('لم تُلتقط أي بنود جرد')
    expect(alert).not.toHaveTextContent('توجد جلسة جرد جارية بالفعل')
  }, 30000)

  it('keeps the freeze-policy controls and actions contained at phone width without hiding overflow', async () => {
    useHandlers()
    renderPage()

    await screen.findByRole('heading', { level: 1 })

    // Fixed widths are a DESKTOP bound only; on a phone the controls fill the
    // card instead of widening it (the 320px reason field used to overflow a
    // 308px content box and push the planned card outside the viewport).
    const reason = screen.getByPlaceholderText('سبب سياسة التجميد')
    expect(reason.className).toContain('w-full')
    expect(reason.className).toContain('sm:w-80')
    expect(reason.className.split(/\s+/)).not.toContain('w-80')

    const trigger = freezePolicyTrigger()
    expect(trigger.className).toContain('w-full')
    expect(trigger.className).toContain('sm:w-64')
    expect(trigger.className.split(/\s+/)).not.toContain('w-64')

    // Containment is achieved by shrinking to the container, NEVER by clipping.
    const policyPanel = screen.getByRole('heading', { name: 'تعديل سياسة التجميد' }).parentElement
    expect(policyPanel?.className).toContain('min-w-0')
    expect(policyPanel?.className).not.toContain('overflow-hidden')
    expect(policyPanel?.className).not.toContain('overflow-x-hidden')

    for (const button of [
      screen.getByRole('button', { name: START }),
      screen.getByRole('button', { name: 'حفظ السياسة' }),
    ]) {
      expect(button.className).toContain('w-full')
      expect(button.className).toContain('sm:w-auto')
    }
  }, 20000)

  it('adopts the server freeze policy when the count resolves after mount', async () => {
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, async () => {
        await delay(150)
        return okJson({ ...countDetail(1, 'Planned'), freezePolicy: 'HardFreeze' })
      }),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    renderPage()

    await waitFor(() => expect(freezePolicyTrigger()).toHaveTextContent(HARD_FREEZE_LABEL))
  }, 20000)

  it('keeps the dirty freeze-policy draft when a refetch changes the server policy', async () => {
    let serverPolicy = 'SoftFreeze'
    let serverRowVersion = 1
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson({ ...countDetail(serverRowVersion, 'Planned'), freezePolicy: serverPolicy }),
      ),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    const { queryClient } = renderPage()

    await screen.findByRole('heading', { level: 1 })
    await pickFreezePolicy(user, HARD_FREEZE_LABEL)
    await user.type(screen.getByPlaceholderText('سبب سياسة التجميد'), 'سبب التجمد الصارم')
    expect(freezePolicyTrigger()).toHaveTextContent(HARD_FREEZE_LABEL)

    // Another user changes the server policy; the refetch must not stomp the draft.
    serverPolicy = 'NoFreeze'
    serverRowVersion = 2
    await refetchCount(queryClient)

    // The server value is visible in the session facts (fresh, not assumed)...
    expect(await screen.findByText(NO_FREEZE_LABEL)).toBeInTheDocument()
    // ...while the control and the reason keep the user's in-progress draft.
    expect(freezePolicyTrigger()).toHaveTextContent(HARD_FREEZE_LABEL)
    expect(screen.getByPlaceholderText('سبب سياسة التجميد')).toHaveValue('سبب التجمد الصارم')
  }, 30000)

  it('clears the reason after a successful save and mirrors the saved server policy', async () => {
    let serverPolicy = 'SoftFreeze'
    let serverRowVersion = 1
    let savedBody:
      | { freezePolicy?: string; freezePolicyReason?: string; expectedRowVersion?: number }
      | undefined
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson({ ...countDetail(serverRowVersion, 'Planned'), freezePolicy: serverPolicy }),
      ),
      http.put(
        API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/freeze-policy',
        async ({ request }) => {
          savedBody = (await request.json()) as typeof savedBody
          serverPolicy = savedBody?.freezePolicy ?? serverPolicy
          serverRowVersion = 2
          return okJson(countDetail(2, 'Planned'))
        },
      ),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    const { queryClient } = renderPage()

    await screen.findByRole('heading', { level: 1 })
    await pickFreezePolicy(user, HARD_FREEZE_LABEL)
    await user.type(screen.getByPlaceholderText('سبب سياسة التجميد'), 'سبب التجمد الصارم')
    await user.click(screen.getByRole('button', { name: 'حفظ السياسة' }))

    await waitFor(() => expect(savedBody).toBeDefined(), { timeout: 8000 })
    expect(savedBody).toEqual({
      freezePolicy: 'HardFreeze',
      freezePolicyReason: 'سبب التجمد الصارم',
      expectedRowVersion: 1,
    })

    // Reason cleared, and the control shows the policy the server now reports.
    await waitFor(() => expect(screen.getByPlaceholderText('سبب سياسة التجميد')).toHaveValue(''))
    await waitFor(() => expect(freezePolicyTrigger()).toHaveTextContent(HARD_FREEZE_LABEL))

    // Dirty was cleared by the save: a later server change flows into the control.
    serverPolicy = 'NoFreeze'
    serverRowVersion = 3
    await refetchCount(queryClient)
    await waitFor(() => expect(freezePolicyTrigger()).toHaveTextContent(NO_FREEZE_LABEL))
  }, 30000)

  it('never offers the abort action for a Planned count the domain refuses to abort', async () => {
    useHandlers()
    renderPage(['count.view', 'count.abort'])

    await screen.findByRole('heading', { level: 1 })

    // The domain aborts InProgress only (RESOLUTION-037): a Planned count that
    // was never started is cancelled through plan management, so offering the
    // abort card would guarantee a failing request.
    expect(screen.queryByRole('button', { name: 'إلغاء الجلسة' })).toBeNull()
    expect(screen.queryByLabelText('سبب إلغاء جلسة الجرد')).toBeNull()
  }, 20000)

  it('aborts an InProgress count with the unchanged reason and row version', async () => {
    cancelledBody = undefined
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson(countDetail(1, 'InProgress')),
      ),
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/lines', () =>
        okPageJson([], { page: 1, pageSize: 20, totalCount: 0, totalPages: 0 }),
      ),
      http.get(API_BASE_URL + '/warehouses/' + WAREHOUSE_ID + '/inventory-freeze-status', () =>
        okJson({
          warehouseId: WAREHOUSE_ID,
          isPostingBlocked: false,
          isProvisional: false,
          hasSoftFreezeWarning: false,
          activeCounts: [],
        }),
      ),
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/cancel', async ({ request }) => {
        cancelledBody = (await request.json()) as typeof cancelledBody
        return okJson({})
      }),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    renderPage(['count.view', 'count.abort'])

    const reason = await screen.findByLabelText('سبب إلغاء جلسة الجرد')
    await user.type(reason, 'سبب الإلغاء')
    await user.click(screen.getByRole('button', { name: 'إلغاء الجلسة' }))

    await waitFor(() => expect(cancelledBody).toBeDefined(), { timeout: 8000 })
    expect(cancelledBody).toEqual({ expectedRowVersion: 1, reason: 'سبب الإلغاء' })
  }, 30000)

  it('offers a neutral recovery on a start conflict and reloads the count before the retry', async () => {
    let countGets = 0
    let serverRowVersion = 1
    const attemptedVersions: number[] = []
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () => {
        countGets += 1
        return okJson(countDetail(serverRowVersion, 'Planned'))
      }),
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/start', async ({ request }) => {
        const body = (await request.json()) as { expectedRowVersion?: number }
        attemptedVersions.push(body.expectedRowVersion ?? -1)
        if (attemptedVersions.length === 1) {
          return errJson(409, {
            code: 'INVENTORY_COUNTS_ROW_VERSION_MISMATCH',
            message: 'The count was modified by another request.',
          })
        }
        return okJson(countDetail(serverRowVersion + 1, 'InProgress'))
      }),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    renderPage()

    await screen.findByRole('button', { name: START })
    await user.click(screen.getByRole('button', { name: START }))
    await user.click(await screen.findByRole('button', { name: START }))

    // A 409 is not left as generic inline copy: it opens the recovery flow.
    expect(await screen.findByText('تعارض على جلسة الجرد')).toBeInTheDocument()

    // Another user bumped the session; recovery must load that version.
    serverRowVersion = 2
    await user.click(screen.getByRole('button', { name: 'تحميل النسخة الأحدث' }))

    await waitFor(() => expect(countGets).toBe(2))
    await waitFor(() => expect(screen.queryByText('تعارض على جلسة الجرد')).toBeNull())

    // The retry carries the freshly loaded version, proving the refetch landed.
    await user.click(screen.getByRole('button', { name: START }))
    await user.click(await screen.findByRole('button', { name: START }))
    await waitFor(() => expect(attemptedVersions).toHaveLength(2))
    expect(attemptedVersions[1]).toBe(2)
  }, 30000)

  it('surfaces the recovery dialog when completing is refused with a 409', async () => {
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson(countDetail(1, 'InProgress')),
      ),
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/lines', () =>
        okPageJson([], { page: 1, pageSize: 100, totalCount: 0, totalPages: 0 }),
      ),
      http.get(API_BASE_URL + '/warehouses/' + WAREHOUSE_ID + '/inventory-freeze-status', () =>
        okJson({
          warehouseId: WAREHOUSE_ID,
          isPostingBlocked: false,
          isProvisional: false,
          hasSoftFreezeWarning: false,
          activeCounts: [],
        }),
      ),
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/complete', () =>
        errJson(409, {
          code: 'INVENTORY_COUNTS_ROW_VERSION_MISMATCH',
          message: 'The count was modified by another request.',
        }),
      ),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    renderPage(['count.view', 'count.complete'])

    await user.click(await screen.findByRole('button', { name: 'إكمال الجلسة' }))
    await user.click(await screen.findByRole('button', { name: 'إكمال' }))

    expect(await screen.findByText('تعارض على جلسة الجرد')).toBeInTheDocument()
  }, 30000)

  it('surfaces the recovery dialog when closing is refused with a 409', async () => {
    server.use(
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID, () =>
        okJson(countDetail(1, 'Completed')),
      ),
      http.get(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/lines', () =>
        okPageJson([], { page: 1, pageSize: 100, totalCount: 0, totalPages: 0 }),
      ),
      http.post(API_BASE_URL + '/inventory-counts/' + COUNT_ID + '/close', () =>
        errJson(409, {
          code: 'INVENTORY_COUNTS_ROW_VERSION_MISMATCH',
          message: 'The count was modified by another request.',
        }),
      ),
      ...countNameHandlers({
        warehouses: {
          [WAREHOUSE_ID]:
            '\u0627\u0644\u0645\u0633\u062A\u0648\u062F\u0639 \u0627\u0644\u0645\u0631\u0643\u0632\u064A',
        },
      }),
    )
    const user = userEvent.setup()
    renderPage(['count.view', 'count.close'])

    await user.click(await screen.findByRole('button', { name: 'إغلاق الجلسة' }))
    await user.click(await screen.findByRole('button', { name: 'إغلاق' }))

    expect(await screen.findByText('تعارض على جلسة الجرد')).toBeInTheDocument()
  }, 30000)
})
