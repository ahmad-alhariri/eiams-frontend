import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import { createSessionAdapter, SessionEndedError } from '@/shared/services/session-adapter'
import type { AuthTokenResponse } from '@/shared/auth/session.types'
import { createSessionRole, createSessionScope, createSessionUser } from '@/test/msw/factories'

const response: AuthTokenResponse = {
  accessToken: 'only-in-memory',
  expiresInSeconds: 300,
  session: {
    user: createSessionUser(),
    role: createSessionRole(),
    activeScope: createSessionScope(),
    permissionCodes: [],
  },
}

describe('session adapter', () => {
  it('does not install a refresh result after local clear and reports remote expiry', async () => {
    let resolveRefresh!: (value: AuthTokenResponse) => void
    const adapter = createSessionAdapter(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve
        }),
    )
    const refresh = adapter.refreshSession()
    await Promise.resolve()
    adapter.clearAccessToken()
    resolveRefresh(response)
    await expect(refresh).rejects.toBeInstanceOf(SessionEndedError)
    expect(adapter.hasAccessToken()).toBe(false)

    const events: string[] = []
    adapter.subscribe((event) => {
      if (event.type === 'session-expired') events.push(event.reason ?? 'none')
    })
    adapter.expireSession()
    expect(events).toEqual(['remote'])
  })

  it('does not dispatch or expire a refresh queued before a newer login', async () => {
    let release!: () => void
    const lockGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const refreshRequest = vi.fn(async () => response)
    const adapter = createSessionAdapter(refreshRequest, async (task) => {
      await lockGate
      return task()
    })
    const expired = vi.fn()
    adapter.subscribe((event) => {
      if (event.type === 'session-expired') expired(event)
    })
    const pending = adapter.refreshSession()
    await Promise.resolve()
    adapter.installTokenResponse({ ...response, accessToken: 'new-login-token' })
    release()
    await expect(pending).rejects.toBeInstanceOf(SessionEndedError)
    expect(refreshRequest).not.toHaveBeenCalled()
    expect(expired).not.toHaveBeenCalled()
    const headers = { set: vi.fn(), delete: vi.fn() }
    adapter.applyAuthorizationHeader(headers)
    expect(headers.set).toHaveBeenCalledWith('Authorization', 'Bearer new-login-token')
  })

  it('serializes refresh network work through an injected exclusive lock', async () => {
    let running = 0
    let maximum = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let lockTail = Promise.resolve()
    const exclusive = async <T>(task: () => Promise<T>) => {
      const previous = lockTail
      let unlock!: () => void
      lockTail = new Promise<void>((resolve) => {
        unlock = resolve
      })
      await previous
      try {
        return await task()
      } finally {
        unlock()
      }
    }
    const request = async () => {
      running += 1
      maximum = Math.max(maximum, running)
      await gate
      running -= 1
      return response
    }
    const first = createSessionAdapter(request, exclusive)
    const second = createSessionAdapter(request, exclusive)
    const one = first.refreshSession()
    const two = second.refreshSession()
    await Promise.resolve()
    release()
    await Promise.all([one, two])
    expect(maximum).toBe(1)
  })

  it('binds the authorization context to the principal and assignment, not to rotating permission codes', () => {
    const adapter = createSessionAdapter(async () => response)
    adapter.installTokenResponse(response)
    const captured = adapter.getAuthorizationContext()
    expect(captured).not.toBeNull()

    // A refresh may rotate permission codes (and the access token itself)
    // while naming the same principal in the same assignment. Replaying the
    // original request under that fresh credential stays safe — the server
    // re-authorizes it — so the captured context must not change.
    adapter.installTokenResponse({
      ...response,
      accessToken: 'rotated-access-token',
      session: { ...response.session, permissionCodes: ['document.create'] },
    })
    expect(adapter.getAuthorizationContext()).toBe(captured)

    adapter.installTokenResponse({
      ...response,
      session: {
        ...response.session,
        user: createSessionUser({ id: '00000000-0000-4000-8000-000000000099' }),
      },
    })
    expect(adapter.getAuthorizationContext()).not.toBe(captured)
  })

  it('publishes the transport status and code when a refresh attempt fails', async () => {
    const config = {} as InternalAxiosRequestConfig
    const transportError = new AxiosError(
      'Request failed with status code 404',
      'ERR_BAD_REQUEST',
      config,
      undefined,
      {
        status: 404,
        statusText: 'Not Found',
        headers: {},
        config,
        data: {
          success: false,
          error: {
            code: 'USER_ROLE_SCOPES_NO_ASSIGNMENT',
            message: 'The user has no role-scope assignment.',
            details: {},
            request_id: 'request-1',
          },
        },
      },
    )
    const adapter = createSessionAdapter(async () => {
      throw transportError
    })
    const events: unknown[] = []
    adapter.subscribe((event) => {
      events.push(event)
    })

    await expect(adapter.refreshSession()).rejects.toBe(transportError)
    expect(events).toEqual([
      {
        type: 'session-expired',
        reason: 'refresh-failed',
        httpStatus: 404,
        errorCode: 'USER_ROLE_SCOPES_NO_ASSIGNMENT',
      },
    ])
    expect(adapter.hasAccessToken()).toBe(false)
    expect(adapter.getAuthorizationContext()).toBeNull()
  })
})
