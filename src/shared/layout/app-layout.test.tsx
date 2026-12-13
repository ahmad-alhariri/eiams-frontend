import { render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { http } from 'msw'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import { useAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import { AppLayout } from '@/shared/layout/app-layout'
import { createQueryClient } from '@/shared/services/query.client'
import { okJson } from '@/test/msw/envelope'
import { createOrganization } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

function renderLayout() {
  const queryClient = createQueryClient()
  const router = createMemoryRouter(
    [
      {
        element: <AppLayout />,
        children: [{ path: '/', element: <div data-testid="page-content">محتوى الصفحة</div> }],
      },
    ],
    { initialEntries: ['/'] },
  )

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

describe('AppLayout', () => {
  // The footer brand is sourced from the active organization RECORD, so every
  // render in this suite serves the canonical record through MSW rather than
  // relying on any literal in the component.
  const organization = createOrganization()

  beforeEach(() => {
    // The shared brand hook reads the anonymous minimal projection in every
    // shell too; AppLayout no longer needs a protected /organizations call.
    useAuthSessionStore.setState({ status: 'authenticated' })
    server.use(http.get('/api/v1/organization-brand', () => okJson({ name: organization.name })))
  })

  it('assembles the four chrome regions around the routed page', () => {
    const { container } = renderLayout()

    expect(screen.getByRole('banner')).toBeInTheDocument()
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    expect(screen.getByRole('main', { name: 'محتوى الصفحة' })).toBeInTheDocument()
    expect(screen.getByText('محتوى الصفحة')).toBeInTheDocument()
    expect(screen.getByRole('contentinfo')).toBeInTheDocument()
    expect(container.firstElementChild).toHaveAttribute('dir', 'rtl')
  })

  it('exposes the brand block and sidebar toggles in the header', () => {
    renderLayout()

    expect(screen.getByRole('link', { name: 'الرئيسية' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'فتح قائمة التنقل' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'طي القائمة الجانبية' })).toBeInTheDocument()
  })

  it('prints the authority footer in the muted stone scale', async () => {
    renderLayout()

    const footer = screen.getByRole('contentinfo')
    // The name is an assertion about the served organization record, not about a
    // string embedded in AppLayout.
    await waitFor(() => expect(footer).toHaveTextContent(organization.name))
    expect(footer).toHaveTextContent('نظام إدارة المخزون والأصول المؤسسي')
    expect(footer).toHaveClass('text-stone')
  })
})
