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

  it('does not retry a caller-supplied bearer after a 401', async () => {
    const refreshSession = vi.fn(async () => freshTokens)
    const { client, sessionAdapter, dispose } = createApiClient({
      baseURL: '/api/v1',
      refreshSession,
    })
    // A credential IS held here, so the only thing standing between this
    // caller-supplied header and a shared-cookie refresh-and-replay is the
    // missing captured context: caller-supplied Authorization is never bound.
    sessionAdapter.installTokenResponse({ ...freshTokens, accessToken: 'held-access-token' })
    const seenAuthorizations: (string | null)[] = []
    server.use(
      http.get('/api/v1/inventory/balances', ({ request }) => {
        seenAuthorizations.push(request.headers.get('Authorization'))
        return apiJson({ code: 'AUTH_UNAUTHORIZED' }, { status: 401 })
      }),
    )

    try {
      await expect(
        client.get('/inventory/balances', {
          headers: { Authorization: 'Bearer caller-token' },
        }),
      ).rejects.toMatchObject({ response: { status: 401 } })
    } finally {
      dispose()
    }
    expect(refreshSession).not.toHaveBeenCalled()
    expect(seenAuthorizations).toEqual(['Bearer caller-token'])
  })

  it('does not replay an automatically authorized request after the principal changes during refresh', async () => {
    const differentPrincipal: AuthTokenResponse = {
      ...freshTokens,
      accessToken: 'other-user-token',
      session: {
        ...sessionFixture,
        user: createSessionUser({ id: '00000000-0000-4000-8000-000000000099' }),
      },
    }
    let releaseRefresh!: () => void
    let refreshStarted!: () => void
    const started = new Promise<void>((resolve) => (refreshStarted = resolve))
    const gate = new Promise<void>((resolve) => (releaseRefresh = resolve))
    const refreshSession = vi.fn(async () => {
      refreshStarted()
      await gate
      return differentPrincipal
    })
    let protectedCalls = 0
    const seenAuthorizations: (string | null)[] = []
    const { client, sessionAdapter, dispose } = createApiClient({
      baseURL: '/api/v1',
      refreshSession,
    })
    sessionAdapter.installTokenResponse({
      ...freshTokens,
      accessToken: 'old-user-token',
    })
    server.use(
      http.get('/api/v1/inventory/balances', ({ request }) => {
        protectedCalls += 1
        seenAuthorizations.push(request.headers.get('Authorization'))
        return apiJson({ code: 'AUTH_UNAUTHORIZED' }, { status: 401 })
      }),
    )

    const request = client.get('/inventory/balances')
    await started
    releaseRefresh()
    try {
      await expect(request).rejects.toBeDefined()
    } finally {
      dispose()
    }
    expect(protectedCalls).toBe(1)
    // The refreshed credential belongs to a different principal (the shared
    // cookie now names them), so the old request must never be replayed
    // carrying it — the single dispatched call keeps the old bearer.
    expect(seenAuthorizations).toEqual(['Bearer old-user-token'])
    expect(seenAuthorizations).not.toContain('Bearer other-user-token')
  })

  it('does not refresh or replay a delayed request after the principal switches before its 401 arrives', async () => {
    const refreshSession = vi.fn(async () => freshTokens)
    const { client, sessionAdapter, dispose } = createApiClient({
      baseURL: '/api/v1',
      refreshSession,
    })
    sessionAdapter.installTokenResponse({ ...freshTokens, accessToken: 'old-user-token' })
    let releaseResponse!: () => void
    let signalEntered!: () => void
    const entered = new Promise<void>((resolve) => (signalEntered = resolve))
    const gate = new Promise<void>((resolve) => (releaseResponse = resolve))
    const seenAuthorizations: (string | null)[] = []
    server.use(
      http.get('/api/v1/inventory/balances', async ({ request }) => {
        seenAuthorizations.push(request.headers.get('Authorization'))
        signalEntered()
        await gate
        return apiJson({ code: 'AUTH_UNAUTHORIZED' }, { status: 401 })
      }),
    )

    const request = client.get('/inventory/balances')
    await entered
    // The delayed 401 is still in flight when this runtime switches to a
    // different principal (for example a fresh login in the same tab).
    sessionAdapter.installTokenResponse({
      ...freshTokens,
      accessToken: 'other-user-token',
      session: {
        ...sessionFixture,
        user: createSessionUser({ id: '00000000-0000-4000-8000-000000000099' }),
      },
    })
    releaseResponse()
    try {
      await expect(request).rejects.toMatchObject({ response: { status: 401 } })
    } finally {
      dispose()
    }
    expect(refreshSession).not.toHaveBeenCalled()
    expect(seenAuthorizations).toEqual(['Bearer old-user-token'])
  })
})
