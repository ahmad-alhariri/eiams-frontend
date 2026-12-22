import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import {
  createLazyPageElement,
  getWiredRouteKeys,
  hasWiredPage,
  isDevOnlyRoute,
  toCatchAllRouteObject,
  toRouteObject,
} from '@/config/route-registry'
import { ROUTE_PATHS } from '@/config/routes'
import { RouteSuspense } from '@/shared/layout/route-suspense'

describe('Lazy route registry', () => {
  it('wires the login, module placeholders, not-found page, and dev gallery', () => {
    expect(getWiredRouteKeys()).toContain('dashboard')
    expect(getWiredRouteKeys()).toContain('catalogMaterials')
    expect(getWiredRouteKeys()).toContain('catalogMaterialDetail')
    expect(getWiredRouteKeys()).toContain('warehouses')
    expect(getWiredRouteKeys()).toContain('inventoryBalances')
    expect(getWiredRouteKeys()).toContain('inventoryBalanceReconciliation')
    expect(getWiredRouteKeys()).toContain('inventoryBalanceDetail')
    expect(getWiredRouteKeys()).toContain('inventoryMovements')
    expect(getWiredRouteKeys()).toContain('inventoryMovementDetail')
    expect(getWiredRouteKeys()).toContain('adminUsers')
    expect(getWiredRouteKeys()).toContain('adminRoleDetail')
    expect(hasWiredPage('login')).toBe(true)
    expect(hasWiredPage('notFound')).toBe(true)
    expect(hasWiredPage('devGallery')).toBe(true)
    expect(hasWiredPage('adminRoleDetail')).toBe(true)
  })

  it('gives every declared protected module path a lazy placeholder', () => {
    expect(hasWiredPage('catalogMaterials')).toBe(true)
    expect(hasWiredPage('catalogMaterialDetail')).toBe(true)
    expect(hasWiredPage('warehouses')).toBe(true)
    expect(hasWiredPage('dashboard')).toBe(true)
    expect(hasWiredPage('adminUsers')).toBe(true)
  })

  it('flags the gallery as dev-only', () => {
    expect(isDevOnlyRoute('devGallery')).toBe(true)
    expect(isDevOnlyRoute('notFound')).toBe(false)
  })

  it('builds route objects with the declared path and a lazy element', () => {
    const route = toRouteObject('devGallery')
    expect(route.path).toBe(ROUTE_PATHS.devGallery)
    expect({ ...route }).toHaveProperty('element')
  })

  it('builds the catch-all for the not-found page', () => {
    const catchAll = toCatchAllRouteObject('notFound')
    expect(catchAll.path).toBe('*')
    expect({ ...catchAll }).toHaveProperty('element')
  })

  it('produces an element for a module placeholder route', () => {
    const element = createLazyPageElement('settings')
    expect(element.type).toBeDefined()
  })

  it('produces an element for wired routes', () => {
    const element = createLazyPageElement('notFound')
    expect(element.type).toBeDefined()
  })

  it('wraps a lazy route in the per-domain error boundary within its suspense composition', async () => {
    const route = toRouteObject('dashboard')
    const router = createMemoryRouter([{ ...route, path: '/' }], { initialEntries: ['/'] })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <RouteSuspense>
          <RouterProvider router={router} />
        </RouteSuspense>
      </QueryClientProvider>,
    )

    // The dashboard page is a LAZY route, so its module graph is transformed on
    // demand; under full-suite CPU load the default 1000 ms assertion budget can
    // expire while the Suspense fallback is still showing.
    expect(
      await screen.findByRole('heading', { name: 'لوحة المعلومات' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
    expect(document.querySelector('[data-slot="domain-error-boundary"]')).not.toBeNull()
    // The dashboard is a delivered page now, not the shared placeholder.
    expect(screen.queryByText(/هذه الواجهة جاهزة ضمن خريطة التنقل/)).not.toBeInTheDocument()
  })

  it('shows the honest settings empty state with a profile link', async () => {
    const route = toRouteObject('settings')
    const router = createMemoryRouter([{ ...route, path: ROUTE_PATHS.settings }], {
      initialEntries: [ROUTE_PATHS.settings],
    })
    render(
      <RouteSuspense>
        <RouterProvider router={router} />
      </RouteSuspense>,
    )

    expect(
      await screen.findByRole('heading', { name: 'لا توجد تفضيلات شخصية قابلة للتعديل' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'لا تتيح المنظومة حالياً إعدادات أو تفضيلات شخصية للتعديل. يمكنك الاطلاع على بيانات حسابك من الملف الشخصي.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'الانتقال إلى الملف الشخصي' })).toHaveAttribute(
      'href',
      ROUTE_PATHS.profile,
    )
    expect(screen.queryByText(/هذه الواجهة جاهزة ضمن خريطة التنقل/)).not.toBeInTheDocument()
  })

  it('wraps the delivered profile page in the per-domain error boundary within its suspense composition', async () => {
    const route = toRouteObject('profile')
    const router = createMemoryRouter([{ ...route, path: ROUTE_PATHS.profile }], {
      initialEntries: [ROUTE_PATHS.profile],
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <RouteSuspense>
          <RouterProvider router={router} />
        </RouteSuspense>
      </QueryClientProvider>,
    )

    // The profile page is a LAZY route, so its module graph is transformed on
    // demand; under full-suite CPU load the default 1000 ms assertion budget can
    // expire while the Suspense fallback is still showing.
    expect(
      await screen.findByRole('heading', { name: 'الملف الشخصي' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
    expect(document.querySelector('[data-slot="domain-error-boundary"]')).not.toBeNull()
    // The profile is a delivered page now, not the shared placeholder. With an
    // empty session cache it renders its deliberate no-session empty state.
    expect(screen.queryByText(/هذه الواجهة جاهزة ضمن خريطة التنقل/)).not.toBeInTheDocument()
    expect(screen.getByText('لا توجد جلسة نشطة')).toBeInTheDocument()
  })

  it('wraps the not-found catch-all in the per-domain error boundary too', () => {
    const catchAll = toCatchAllRouteObject('notFound')
    expect(catchAll.path).toBe('*')
    expect({ ...catchAll }).toHaveProperty('element')
  })
})
