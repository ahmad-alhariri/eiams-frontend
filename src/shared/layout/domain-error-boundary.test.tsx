import { createMemoryRouter, RouterProvider } from 'react-router'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DomainErrorBoundary } from '@/shared/layout/domain-error-boundary'

function HealthyPage() {
  return <p>صفحة سليمة</p>
}

const ENGLISH_ERROR_MESSAGE = 'Synthetic render failure thrown by the boundary test page'

let recovered = false
function ErrorCrash() {
  if (!recovered) {
    // Deliberately English: the boundary must never render a raw thrown
    // message inside the Arabic product.
    throw new Error(ENGLISH_ERROR_MESSAGE)
  }
  return <p>تعافى العرض بعد إعادة المحاولة</p>
}

function resetRecovery() {
  recovered = false
}

describe('DomainErrorBoundary', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
  })
  it('renders children normally and exposes the boundary slot', async () => {
    resetRecovery()
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <DomainErrorBoundary>
              <HealthyPage />
            </DomainErrorBoundary>
          ),
        },
      ],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)

    expect(await screen.findByText('صفحة سليمة')).toBeInTheDocument()
    expect(document.querySelector('[data-slot="domain-error-boundary"]')).not.toBeNull()
  })

  it('catches a render crash and shows the Arabic error state with retry', async () => {
    resetRecovery()
    const user = userEvent.setup()
    const router = createMemoryRouter(
      [
        {
          path: '/',
          element: (
            <DomainErrorBoundary>
              <ErrorCrash />
            </DomainErrorBoundary>
          ),
        },
      ],
      { initialEntries: ['/'] },
    )
    render(<RouterProvider router={router} />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'تعذر عرض الصفحة' })).toBeInTheDocument()
    // Fixed Arabic description only — the thrown English message is logged to
    // the console, never displayed.
    expect(
      screen.getByText(
        'حدث خطأ غير متوقع أثناء عرض هذه الصفحة. أعد محاولة العرض أو انتقل إلى قسم آخر من النظام.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(ENGLISH_ERROR_MESSAGE))).not.toBeInTheDocument()
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.objectContaining({ message: ENGLISH_ERROR_MESSAGE }),
    )

    recovered = true
    await user.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(screen.getByText('تعافى العرض بعد إعادة المحاولة')).toBeInTheDocument()
  })

  it('clears the error when navigating to another route', async () => {
    resetRecovery()
    const router = createMemoryRouter(
      [
        {
          path: '/a',
          element: (
            <DomainErrorBoundary>
              <ErrorCrash />
            </DomainErrorBoundary>
          ),
        },
        {
          path: '/b',
          element: (
            <DomainErrorBoundary>
              <HealthyPage />
            </DomainErrorBoundary>
          ),
        },
      ],
      { initialEntries: ['/a'] },
    )
    render(<RouterProvider router={router} />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    router.navigate('/b')
    expect(await screen.findByText('صفحة سليمة')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
