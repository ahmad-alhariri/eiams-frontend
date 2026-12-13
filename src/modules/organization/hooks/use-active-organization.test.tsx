import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http } from 'msw'
import type { PropsWithChildren } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import { useActiveOrganization } from '@/modules/organization/hooks/use-active-organization'
import { createQueryClient } from '@/shared/services/query.client'
import { okJson } from '@/test/msw/envelope'
import { server } from '@/test/msw/server'

const BRAND = 'الهيئة المركزية للرقابة والتفتيش'

function createWrapper() {
  const client = createQueryClient()
  return {
    Wrapper({ children }: PropsWithChildren) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    },
  }
}

function installBrandHandlers() {
  const calls = { brand: 0, organizations: 0, refresh: 0 }
  server.use(
    http.get('/api/v1/organization-brand', () => {
      calls.brand += 1
      return okJson({ name: BRAND })
    }),
    http.get('/api/v1/organizations', () => {
      calls.organizations += 1
      return okJson([])
    }),
    http.post('/api/v1/auth/refresh', () => {
      calls.refresh += 1
      return okJson({})
    }),
  )
  return calls
}

describe('useActiveOrganization public brand source', () => {
  beforeEach(() => {
    useAuthSessionStore.setState({ status: 'unauthenticated' })
  })

  it('resolves the brand from the org record for an anonymous visitor', async () => {
    const calls = installBrandHandlers()

    const { Wrapper } = createWrapper()
    const { result } = renderHook(() => useActiveOrganization(), { wrapper: Wrapper })

    await waitFor(() => expect(result.current.data?.name).toBe(BRAND))
    expect(calls.brand).toBe(1)
    // The logged-out login page must not touch the protected directory or
    // trigger the 401 → /auth/refresh chain (login diagram card #7).
    expect(calls.organizations).toBe(0)
    expect(calls.refresh).toBe(0)
  })

  it('keeps using the public projection for an authenticated session', async () => {
    useAuthSessionStore.setState({ status: 'authenticated' })
    const calls = installBrandHandlers()

    const { Wrapper } = createWrapper()
    const { result } = renderHook(() => useActiveOrganization(), { wrapper: Wrapper })

    await waitFor(() => expect(result.current.data?.name).toBe(BRAND))
    expect(calls.brand).toBe(1)
    expect(calls.organizations).toBe(0)
  })

  it('shows no invented brand when the record carries an empty name', async () => {
    server.use(http.get('/api/v1/organization-brand', () => okJson({ name: '' })))

    const { Wrapper } = createWrapper()
    const { result } = renderHook(() => useActiveOrganization(), { wrapper: Wrapper })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    // No hardcoded fallback literal: absence is reported honestly.
    expect(result.current.data?.name).toBe('')
  })
})
