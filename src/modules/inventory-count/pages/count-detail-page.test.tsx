import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { okJson } from '@/test/msw/envelope'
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
})
