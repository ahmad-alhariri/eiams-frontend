import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { readTransportError } from '@/shared/api/envelope'
import { normalizeApiError } from '@/shared/services/api-error'
import { errJson, okJson } from '@/test/msw/envelope'
import { createAuthTokenResponse } from '@/test/msw/factories'
import { server } from '@/test/msw/server'
import { registerTestTransportHarness } from '@/test/support/test-transport-harness'

const API_BASE_URL = '/api/v1'
const createHarness = registerTestTransportHarness(API_BASE_URL)

describe('401 refresh interceptor — session-hint gate', () => {
  it('does not call /auth/refresh on a 401 when no session credential exists', async () => {
    const { transport } = createHarness()
    let refreshCalls = 0

    server.use(
      http.get(`${API_BASE_URL}/inventory/balances`, () =>
        errJson(401, { code: 'AUTHENTICATION_REQUIRED', message: 'Unauthorized.' }),
      ),
      http.post(`${API_BASE_URL}/auth/refresh`, () => {
        refreshCalls += 1
        // What the real backend answers with no refresh cookie.
        return errJson(400, {
          code: 'USERS_INVALID_REFRESH_TOKEN',
          message: 'Invalid refresh token.',
        })
      }),
    )

    const error = await transport
      .request({ path: '/inventory/balances', method: 'GET' })
      .catch((reason: unknown) => reason)

    // Nothing to refresh: the anonymous 401 must surface on its own without a
    // second request that 400s and can trip the shared per-IP limiter.
    expect(refreshCalls).toBe(0)
    expect(normalizeApiError(error).status).toBe(401)
    expect(readTransportError(error)).toEqual({
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
    })
  })

  it('refreshes once and retries when the failed request carried an expired session token', async () => {
    const { transport, bundle } = createHarness()
    bundle.sessionAdapter.installTokenResponse(createAuthTokenResponse())

    let refreshCalls = 0
    let balancesCalls = 0
    let authorizationOnRetry: string | null = null

    server.use(
      http.get(`${API_BASE_URL}/inventory/balances`, ({ request }) => {
        balancesCalls += 1
        if (balancesCalls === 1) {
          return errJson(401, { code: 'AUTHENTICATION_REQUIRED', message: 'Unauthorized.' })
        }
        authorizationOnRetry = request.headers.get('Authorization')
        return okJson({ balances: [] })
      }),
      http.post(`${API_BASE_URL}/auth/refresh`, () => {
        refreshCalls += 1
        return okJson(createAuthTokenResponse({ accessToken: 'refreshed-access-token' }))
      }),
    )

    const result = await transport.request<{ balances: readonly unknown[] }>({
      path: '/inventory/balances',
      method: 'GET',
    })

    expect(result).toEqual({ balances: [] })
    expect(refreshCalls).toBe(1)
    expect(authorizationOnRetry).toBe('Bearer refreshed-access-token')
  })

  it('coalesces concurrent 401s into a single refresh while a session exists', async () => {
    const { transport, bundle } = createHarness()
    bundle.sessionAdapter.installTokenResponse(createAuthTokenResponse())

    let refreshCalls = 0
    let balancesCalls = 0

    server.use(
      http.get(`${API_BASE_URL}/inventory/balances`, () => {
        balancesCalls += 1
        return balancesCalls <= 2
          ? errJson(401, { code: 'AUTHENTICATION_REQUIRED', message: 'Unauthorized.' })
          : okJson({ balances: [] })
      }),
      http.post(`${API_BASE_URL}/auth/refresh`, () => {
        refreshCalls += 1
        return okJson(createAuthTokenResponse({ accessToken: 'refreshed-access-token' }))
      }),
    )

    const results = await Promise.all([
      transport.request({ path: '/inventory/balances', method: 'GET' }),
      transport.request({ path: '/inventory/balances', method: 'GET' }),
    ])

    expect(results).toHaveLength(2)
    expect(refreshCalls).toBe(1)
  })
})
