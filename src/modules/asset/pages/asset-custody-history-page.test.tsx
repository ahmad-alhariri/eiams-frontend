import { QueryClientProvider } from '@tanstack/react-query'
import { okJson, okPageJson } from '@/test/msw/envelope'
import { render, screen } from '@testing-library/react'
import { http } from 'msw'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'

import AssetCustodyHistoryPage from './asset-custody-history-page'
import { fixtureUuid } from '@/test/msw/factories'
import { server } from '@/test/msw/server'
import { createQueryClient } from '@/shared/services/query.client'

const API_BASE_URL = '/api/v1'
const ASSET_ID = '23533333-3333-4333-8333-333333333335'

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({
    activeScopeCacheKey: { kind: 'enterprise' } as unknown,
  }),
}))

function useCustodyTimelineHandler() {
  server.use(
    // Live wire shape (D-INT-02): GET /assets/{assetId}/custody-timeline
    // answers ApiResponse<IReadOnlyList<AssetCustodyTimelineResponse>>.
    // The row carries holderType + holderId (no embedded display name) and
    // uses `fromUtc` / `toUtc` rather than `fromTs` / `toTs`. The display
    // name asserted in the body is overlaid by the page from the type+id pair
    // until the counterpart lookup pipeline is added.
    http.get(`${API_BASE_URL}/assets/:assetId/custody-timeline`, () =>
      okJson([
        {
          assetId: ASSET_ID,
          custodyId: fixtureUuid(61),
          custodyKind: 'Operational',
          fromUtc: '2026-07-01T08:00:00.000Z',
          toUtc: '2026-08-01T07:59:59.999Z',
          holderId: fixtureUuid(21),
          holderType: 'OrganizationalUnit',
          issueDocumentId: fixtureUuid(155),
          returnDocumentId: null,
          rowVersion: 1,
          status: 'Closed',
        },
        {
          assetId: ASSET_ID,
          custodyId: fixtureUuid(62),
          custodyKind: 'Personal',
          fromUtc: '2026-08-01T08:00:00.000Z',
          toUtc: null,
          holderId: fixtureUuid(15),
          holderType: 'Employee',
          issueDocumentId: fixtureUuid(155),
          returnDocumentId: null,
          rowVersion: 1,
          status: 'Active',
        },
      ]),
    ),
  )
}

function renderPage() {
  const client = createQueryClient()
  return render(
    <MemoryRouter initialEntries={[`/assets/${ASSET_ID}/custody`]}>
      <QueryClientProvider client={client}>
        <Routes>
          <Route path="/assets/:assetId/custody" element={<AssetCustodyHistoryPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  )
}

describe('AssetCustodyHistoryPage (e19-t08)', () => {
  it('renders the immutable timeline newest-first with both closed and active rows', async () => {
    useCustodyTimelineHandler()
    renderPage()

    // Live timeline row exposes holderType + holderId only (no embedded
    // display name); the shared presenter renders the Arabic holder type with
    // a shortened id, keeping the full GUID in the cell's `title`.
    expect(await screen.findByText(/موظف/)).toBeInTheDocument()
    expect(screen.getByText(/وحدة تنظيمية/)).toBeInTheDocument()
    // formatCustodyHolder: Arabic type is the label, the shortened id is the
    // secondary text, and the full GUID appears only in `title`.
    const employeeHolder = screen.getByText('موظف')
    expect(employeeHolder).toHaveAttribute('title', fixtureUuid(15))
    expect(employeeHolder.textContent).toBe('موظف — 00000000…')
    const unitHolder = screen.getByText('وحدة تنظيمية')
    expect(unitHolder).toHaveAttribute('title', fixtureUuid(21))
    expect(unitHolder.textContent).toBe('وحدة تنظيمية — 00000000…')
    expect(document.body.textContent).not.toContain(fixtureUuid(15))
    expect(document.body.textContent).not.toContain(fixtureUuid(21))
    expect(document.body.textContent).not.toContain('Employee:')
    expect(document.body.textContent).not.toContain('OrganizationalUnit:')
    // Newest first: the Personal row (Aug) precedes the Operational row (Jul).
    const rows = screen.getAllByRole('row')
    const bodyText = rows.map((row) => row.textContent ?? '')
    const personalIndex = bodyText.findIndex((text) => text.includes('موظف'))
    const operationalIndex = bodyText.findIndex((text) => text.includes('وحدة تنظيمية'))
    expect(personalIndex).toBeGreaterThan(-1)
    expect(operationalIndex).toBeGreaterThan(-1)
    expect(personalIndex).toBeLessThan(operationalIndex)
    expect(screen.getByText('حفظ شخصي')).toBeInTheDocument()
    expect(screen.getByText('حفظ تشغيلي')).toBeInTheDocument()
  })

  it('renders a null-holder row with the holder type only and no exposed id', async () => {
    // Server-valid null row: `Guid? HolderId` / `Guid? IssueDocumentId`,
    // nulled when the holder identity or issue document is outside the
    // caller's visible scope. The Arabic holder type and custody kind still
    // render; with no id there is no shortened identifier, no title, and no
    // document link.
    server.use(
      http.get(`${API_BASE_URL}/assets/:assetId/custody-timeline`, () =>
        okJson([
          {
            assetId: ASSET_ID,
            custodyId: fixtureUuid(63),
            custodyKind: 'Personal',
            fromUtc: '2026-09-01T08:00:00.000Z',
            toUtc: '2026-09-15T08:00:00.000Z',
            holderId: null,
            holderType: 'Employee',
            issueDocumentId: null,
            returnDocumentId: null,
            rowVersion: 1,
            status: 'Closed',
          },
        ]),
      ),
    )
    renderPage()

    const holder = await screen.findByText('موظف')
    // No secondary shortened id and no `title` tooltip without an id.
    expect(holder.textContent).toBe('موظف')
    expect(holder).not.toHaveAttribute('title')
    expect(screen.getByText('حفظ شخصي')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('null')
    expect(document.body.textContent).not.toContain(fixtureUuid(63))
  })

  it('shows the read-only notice and no mutation actions', async () => {
    useCustodyTimelineHandler()
    renderPage()

    await screen.findByText(/موظف/)
    expect(screen.getByText(/للقراءة فقط ولا يجوز تعديله أو حذفه/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'تكليف موظف' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'مبادلة المسؤولية' })).toBeNull()
  })

  it('reports a capped walk instead of claiming the timeline is complete', async () => {
    // The service walks at most ten pages. Serve eleven so the walk stops at
    // the cap and the page must show its bounded-result notice rather than
    // presenting the first ten rows as the whole history.
    server.use(
      http.get(`${API_BASE_URL}/assets/:assetId/custody-timeline`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? '1')
        return okPageJson(
          [
            {
              assetId: ASSET_ID,
              custodyId: fixtureUuid(70 + page),
              custodyKind: 'Personal',
              fromUtc: '2026-08-01T08:00:00.000Z',
              toUtc: null,
              holderId: fixtureUuid(15),
              holderType: 'Employee',
              issueDocumentId: fixtureUuid(155),
              returnDocumentId: null,
              rowVersion: 1,
              status: 'Active',
            },
          ],
          { page, pageSize: 100, totalCount: 1100, totalPages: 11 },
        )
      }),
    )
    renderPage()

    // The notice renders both as the card description and as the
    // role="status" paragraph, so a single-text query matches twice. Assert
    // at least one match is the status paragraph (its accessible name is not
    // taken from content, so findByRole({ name }) cannot select it).
    const notices = await screen.findAllByText(/عُرضت أول ١٠ من ١٬١٠٠ سطرًا/)
    expect(notices.some((el) => el.getAttribute('role') === 'status')).toBe(true)
  })
})
