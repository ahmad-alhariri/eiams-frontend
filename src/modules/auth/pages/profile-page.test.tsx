import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { describe, expect, it } from 'vitest'

import ProfilePage from '@/modules/auth/pages/profile-page'
import { authSessionQueryKey } from '@/modules/auth/services/session-lifecycle'
import type { SessionResponse } from '@/modules/auth/types/session.types'
import { okJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

const API_BASE_URL = '/api/v1'

const EMAIL = 'warehouse.manager@eiams.local'

function sessionWith(overrides: Partial<SessionResponse> = {}): SessionResponse {
  return {
    user: {
      id: '10000000-0000-4000-8000-000000000001',
      email: EMAIL,
      firstName: 'أحمد',
      lastName: 'الحريري',
      employeeId: '10000000-0000-4000-8000-000000000003',
      employeeName: 'سارة منصور',
    },
    role: {
      id: '10000000-0000-4000-8000-000000000002',
      name: 'WarehouseManager',
      nameAr: 'مدير مستودع',
      description: null,
    },
    activeScope: {
      scopeType: 'Warehouse',
      scopeId: '20000000-0000-4000-8000-000000000001',
      scopeName: 'المستودع المركزي',
    },
    permissionCodes: ['inventory.view'],
    ...overrides,
  }
}

/**
 * Seeds the one cached session the page's cache observer reads, through a
 * fresh `QueryClient` per test — the production read path with no session
 * request of its own.
 */
function createWrapper(session: SessionResponse | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (session !== undefined) {
    client.setQueryData(authSessionQueryKey, session)
  }

  return function QueryWrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

/** Counts `/auth/session` calls so a test can prove the page fires none. */
function countSessionRequests(session: SessionResponse) {
  let requests = 0
  server.use(
    http.get(`${API_BASE_URL}/auth/session`, () => {
      requests += 1
      return okJson(session)
    }),
  )
  return () => requests
}

describe('ProfilePage', () => {
  it('projects the signed-in user from the cached session and fires no session request', () => {
    const session = sessionWith()
    const sessionRequests = countSessionRequests(session)

    const { container } = render(<ProfilePage />, { wrapper: createWrapper(session) })

    expect(screen.getByRole('heading', { level: 1, name: 'الملف الشخصي' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'بيانات الحساب' })).toBeInTheDocument()
    expect(container.querySelector('[dir="rtl"]')).not.toBeNull()

    // Full name: the identity row and the labelled field, both derived from
    // firstName/lastName through the shared session-display helper. The
    // avatar carries the same helper's initials ('أح', article skipped).
    expect(screen.getAllByText('أحمد الحريري')).toHaveLength(2)
    expect(screen.getByText('أح')).toBeInTheDocument()
    expect(screen.getByText('الاسم الكامل')).toBeInTheDocument()

    // Email reads left-to-right inside its field so the address is never
    // reordered by RTL bidi rules, and wraps instead of overflowing.
    const email = screen.getByText(EMAIL)
    expect(email.closest('dd')).toHaveAttribute('dir', 'ltr')
    expect(email).toHaveClass('break-all')

    // The authoritative Arabic role label, never the English code name.
    expect(screen.getByText('مدير مستودع')).toBeInTheDocument()
    expect(screen.queryByText('WarehouseManager')).not.toBeInTheDocument()

    // Current scope: the Arabic type label plus the server's scope name.
    expect(screen.getByText('نطاق العمل الحالي')).toBeInTheDocument()
    expect(screen.getByText('مستودع — المستودع المركزي')).toBeInTheDocument()

    // Linked employee, shown only because the projection carries one.
    expect(screen.getByText('الموظف المرتبط')).toBeInTheDocument()
    expect(screen.getByText('سارة منصور')).toBeInTheDocument()

    // Read-only: no edit affordance, and no request beyond the cache.
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(sessionRequests()).toBe(0)
  })

  it('renders a deliberate empty state and no user data when no session is cached', () => {
    const sessionRequests = countSessionRequests(sessionWith())

    render(<ProfilePage />, { wrapper: createWrapper(undefined) })

    expect(screen.getByRole('heading', { level: 1, name: 'الملف الشخصي' })).toBeInTheDocument()
    expect(screen.getByText('لا توجد جلسة نشطة')).toBeInTheDocument()
    expect(
      screen.getByText('لم يتم تحميل جلسة مستخدم نشطة، لذلك لا توجد بيانات شخصية لعرضها هنا.'),
    ).toBeInTheDocument()

    expect(screen.queryByText('الاسم الكامل')).not.toBeInTheDocument()
    expect(screen.queryByText(/@eiams\.local/u)).not.toBeInTheDocument()
    expect(screen.queryByText('مدير مستودع')).not.toBeInTheDocument()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(sessionRequests()).toBe(0)
  })

  it('omits the linked-employee row when the session carries no linked employee', () => {
    const session = sessionWith({
      user: {
        id: '10000000-0000-4000-8000-000000000001',
        email: EMAIL,
        firstName: 'أحمد',
        lastName: 'الحريري',
        employeeId: null,
        employeeName: null,
      },
    })

    render(<ProfilePage />, { wrapper: createWrapper(session) })

    expect(screen.getAllByText('أحمد الحريري')).toHaveLength(2)
    expect(screen.getByText(EMAIL)).toBeInTheDocument()
    expect(screen.queryByText('الموظف المرتبط')).not.toBeInTheDocument()
    expect(screen.queryByText('سارة منصور')).not.toBeInTheDocument()
  })

  it('shows the Arabic enterprise scope label instead of the server English scope name', () => {
    const session = sessionWith({
      activeScope: { scopeType: 'Enterprise', scopeId: null, scopeName: 'Enterprise' },
    })

    render(<ProfilePage />, { wrapper: createWrapper(session) })

    expect(screen.getByText('مستوى المؤسسة')).toBeInTheDocument()
    expect(screen.queryByText('Enterprise')).not.toBeInTheDocument()
  })
})
