import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, screen, waitFor } from '@testing-library/react'
import { http } from 'msw'
import { type PropsWithChildren } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useReverseAdjustmentAction } from '@/modules/adjustment/hooks/use-adjustment-actions'
import { toast } from '@/shared/ui/toast-manager'
import { apiJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

vi.mock('@/shared/ui/toast-manager', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const ADJUSTMENT_ID = '423e4567-e89b-42d3-a456-426614174004'
/** The compensating document the server creates (as a Draft) on reversal. */
const REVERSAL_ID = '523e4567-e89b-42d3-a456-426614174005'

/** Exposes the router location so the post-reversal navigation is observable. */
function CurrentPath() {
  const { pathname } = useLocation()
  return <span data-testid="current-path">{pathname}</span>
}

function createWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return function Wrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={[`/adjustments/${ADJUSTMENT_ID}`]}>
        <QueryClientProvider client={client}>
          <CurrentPath />
          {children}
        </QueryClientProvider>
      </MemoryRouter>
    )
  }
}

beforeEach(() => {
  server.resetHandlers()
  vi.clearAllMocks()
})

describe('useReverseAdjustmentAction (FQ15-REVERSE-TOAST)', () => {
  // A real reversal only CREATES the compensating document as a Draft — the
  // reversal has no stock effect until that draft is itself posted. The old
  // toast («تم عكس السند وإنشاء السند المقابل») claimed the reversal was
  // already in effect.
  it('reports a draft reversal that takes effect only when posted, and still navigates to it', async () => {
    server.use(
      http.post(`*/api/v1/adjustments/${ADJUSTMENT_ID}/reverse`, () =>
        apiJson({ id: REVERSAL_ID }, { status: 201 }),
      ),
    )

    const { result } = renderHook(() => useReverseAdjustmentAction(ADJUSTMENT_ID), {
      wrapper: createWrapper(),
    })

    result.current.mutate({ rowVersion: 7, reason: 'خطأ في الترحيل' })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith({
      title: 'تم إنشاء مسودة العكس',
      description: 'يسري أثر العكس عند ترحيل السند المقابل',
    })
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: 'تم عكس السند وإنشاء السند المقابل' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('current-path')).toHaveTextContent(`/adjustments/${REVERSAL_ID}`),
    )
  })
})
