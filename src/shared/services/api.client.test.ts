import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { http } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import type { AuthTokenResponse, SessionResponse } from '@/shared/auth/session.types'
import { createApiClient } from '@/shared/services/api.client'
import { apiJson, okJson } from '@/test/msw/envelope'
import { createSessionRole, createSessionScope, createSessionUser } from '@/test/msw/factories'
import { server } from '@/test/msw/server'

/**
 * Revert-proof: if the transport stops using the shared unwrap helper,
 * this source-scan fails. The transport is the ONLY production consumer
 * of `unwrapData`; removing the call would make the helper dead again.
 */
describe('transport unwrap discipline', () => {
  it('calls unwrapData inside the shared transport (harness path)', () => {
    const source = readFileSync(join(process.cwd(), 'src/shared/services/api.client.ts'), 'utf8')
    expect(source).toContain('unwrapData(')
  })

  it('calls unwrapData inside the production transport', () => {
    const source = readFileSync(join(process.cwd(), 'src/shared/api/axios-transport.ts'), 'utf8')
    expect(source).toContain('unwrapData(')
  })
})

/**
 * The 401 refresh-retry guard (api.client.ts): a HELD but expired access
 * token must refresh-and-retry, while an anonymous call (no token held)
 * must surface its 401 without calling `/auth/refresh`. The contract-smoke
 * refresh-retry case models expiry the first way; clearing the token is
 * the anonymous case, not expiry.
 */
describe('401 refresh-retry guard', () => {
  const sessionFixture: SessionResponse = {
    user: createSessionUser(),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: ['document.create'],
  }
  const freshTokens: AuthTokenResponse = {
    accessToken: 'fresh-access-token',
    expiresInSeconds: 300,
    session: sessionFixture,
  }

  it('refreshes and retries when a held token is rejected with 401', async () => {
    const refreshSession = vi.fn(async () => freshTokens)
    const { client, sessionAdapter, dispose } = createApiClient({
      baseURL: '/api/v1',
      refreshSession,
    })
    sessionAdapter.installTokenResponse({ ...freshTokens, accessToken: 'expired-access-token' })
    server.use(
      http.get('/api/v1/auth/session', ({ request }) =>
        request.headers.get('Authorization') === 'Bearer fresh-access-token'
          ? okJson(sessionFixture)
          : apiJson({ code: 'AUTH_UNAUTHORIZED' }, { status: 401 }),
      ),
    )

    try {
      const response = await client.get('/auth/session')
      expect(response.status).toBe(200)
    } finally {
      dispose()
    }
    expect(refreshSession).toHaveBeenCalledOnce()
  })

  it('does not refresh an anonymous 401 (no token held)', async () => {
    const refreshSession = vi.fn(async () => freshTokens)
    const { client, dispose } = createApiClient({ baseURL: '/api/v1', refreshSession })
    server.use(
      http.get('/api/v1/auth/session', () =>
        apiJson({ code: 'AUTH_UNAUTHORIZED' }, { status: 401 }),
      ),
    )

    try {
      await expect(client.get('/auth/session')).rejects.toMatchObject({
        response: { status: 401 },
      })
    } finally {
      dispose()
    }
    expect(refreshSession).not.toHaveBeenCalled()
  })
})
