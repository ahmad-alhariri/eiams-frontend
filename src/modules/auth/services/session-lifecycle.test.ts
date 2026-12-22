import { createAxiosTransport } from '@/shared/api/axios-transport'
import { apiJson, okJson } from '@/test/msw/envelope'
import { HttpResponse, http } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  authSessionQueryKey,
  createAuthSessionLifecycle,
  hasRememberedSession,
  rememberSession,
} from '@/modules/auth/services/session-lifecycle'
import { createAuthService } from '@/modules/auth/services/auth.service'
import { createAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import { createApiClient, type ApiClientBundle } from '@/shared/services/api.client'
import type { SessionSyncMessage } from '@/shared/services/session-sync'
import { createQueryClient } from '@/shared/services/query.client'
import { queryKeys } from '@/shared/services/query-keys'
import type { AuthTokenResponse, SessionResponse } from '@/modules/auth/types/session.types'
import { createSessionRole, createSessionScope, createSessionUser } from '@/test/msw/factories'
import { server } from '@/test/msw/server'
import { stubLocalStorage } from '@/test/support/memory-storage'

const API_BASE_URL = '/api/v1'

const sessionFixture: SessionResponse = {
  user: createSessionUser({ firstName: 'أمين المستودع' }),
  role: createSessionRole(),
  activeScope: createSessionScope(),
  permissionCodes: ['document.create'],
}

const tokenResponse: AuthTokenResponse = {
  accessToken: 'in-memory-refresh-token',
  expiresInSeconds: 300,
  session: sessionFixture,
}

const bundles: ApiClientBundle[] = []

function setupLifecycle(sessionSync?: {
  publish: (
    message: { type: 'session-updated'; session: SessionResponse } | { type: 'session-ended' },
  ) => void
  subscribe: (listener: (message: SessionSyncMessage) => void) => () => void
}) {
  const bundle = createApiClient({ baseURL: API_BASE_URL })
  bundles.push(bundle)
  const queryClient = createQueryClient()
  const sessionStore = createAuthSessionStore(bundle.sessionAdapter)
  const lifecycle = createAuthSessionLifecycle({
    authService: createAuthService(createAxiosTransport(bundle.client)),
    queryClient,
    sessionAdapter: bundle.sessionAdapter,
    sessionStore,
    // Production wiring hands the lifecycle the bundle's own sync, whose
    // runExclusive is the very lock the adapter refreshes under. Fake syncs
    // in these tests replace only the message channel, never the lock.
    sessionSync: sessionSync
      ? { ...sessionSync, runExclusive: bundle.sessionSync.runExclusive }
      : bundle.sessionSync,
  })

  return { bundle, lifecycle, queryClient, sessionStore }
}

function createLifecycleSync() {
  const listeners = new Set<(message: SessionSyncMessage) => void>()
  return {
    publish: vi.fn(),
    subscribe: (listener: (message: SessionSyncMessage) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (message: SessionSyncMessage) => {
      for (const listener of listeners) listener(message)
    },
  }
}

beforeEach(() => {
  // The "signed in before" hint is a browser-context fact, so no case may start
  // with the previous case's.
  stubLocalStorage()
})

afterEach(() => {
  for (const bundle of bundles.splice(0)) {
    bundle.dispose()
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('auth session lifecycle', () => {
  it('hydrates through the credentialed refresh endpoint and caches only the returned session projection', async () => {
    const { lifecycle, queryClient, sessionStore } = setupLifecycle()
    let refreshCredentials: RequestCredentials | null = null

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, ({ request }) => {
        refreshCredentials = request.credentials
        return okJson(tokenResponse)
      }),
    )

    await expect(lifecycle.hydrate()).resolves.toEqual(sessionFixture)
    expect(refreshCredentials).toBe('include')
    expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(sessionFixture)
    expect(sessionStore.getState().status).toBe('authenticated')
    expect(sessionStore.getState()).not.toHaveProperty('session')
  })

  it('clears the adapter, session cache, and protected scoped cache after idempotent logout while retaining public data', async () => {
    const { lifecycle, queryClient, sessionStore } = setupLifecycle()
    let authorization: string | null = null

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.post(`${API_BASE_URL}/auth/logout`, ({ request }) => {
        authorization = request.headers.get('Authorization')
        // 200 with the real empty success envelope — the backend does not answer
        // 204 here, so a bare 204 fixture tested a wire shape that never ships.
        return okJson({})
      }),
    )

    await lifecycle.hydrate()
    queryClient.setQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances'), [10])
    queryClient.setQueryData(queryKeys.public('catalog'), ['material'])

    await expect(lifecycle.logout()).resolves.toBeUndefined()
    expect(authorization).toBe('Bearer in-memory-refresh-token')
    expect(sessionStore.getState().status).toBe('unauthenticated')
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    expect(
      queryClient.getQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances')),
    ).toBeUndefined()
    expect(queryClient.getQueryData(queryKeys.public('catalog'))).toEqual(['material'])
  })

  it('ends the local session and removes protected cache when refresh or logout cannot reach the server', async () => {
    const { lifecycle, queryClient, sessionStore } = setupLifecycle()

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.post(`${API_BASE_URL}/auth/logout`, () => HttpResponse.error()),
    )

    await lifecycle.hydrate()
    queryClient.setQueryData(queryKeys.scoped({ kind: 'site', id: 'site-1' }, 'documents'), [
      'draft',
    ])

    await expect(lifecycle.logout()).rejects.toBeTruthy()
    expect(sessionStore.getState().status).toBe('unauthenticated')
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    expect(
      queryClient.getQueryData(queryKeys.scoped({ kind: 'site', id: 'site-1' }, 'documents')),
    ).toBeUndefined()

    server.use(http.post(`${API_BASE_URL}/auth/refresh`, () => HttpResponse.error()))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(lifecycle.hydrate()).resolves.toBeNull()
    expect(consoleError).not.toHaveBeenCalled()
    expect(sessionStore.getState().status).toBe('unauthenticated')
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
  })

  it('evicts protected caches when a refresh fails during an ordinary protected request', async () => {
    const { bundle, lifecycle, queryClient, sessionStore } = setupLifecycle()

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.get(`${API_BASE_URL}/inventory/balances`, () => new HttpResponse(null, { status: 401 })),
    )

    await lifecycle.hydrate()
    queryClient.setQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances'), [10])
    queryClient.setQueryData(queryKeys.unscoped('catalog'), ['unscoped data'])
    queryClient.setQueryData(queryKeys.public('catalog'), ['material'])

    // The second refresh is the adapter's one allowed retry attempt and fails.
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'auth.session_expired' }, { status: 401 }),
      ),
    )

    await expect(bundle.client.get('/inventory/balances')).rejects.toMatchObject({
      response: { status: 401 },
    })

    await expect.poll(() => queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    await expect
      .poll(() =>
        queryClient.getQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances')),
      )
      .toBeUndefined()
    expect(queryClient.getQueryData(queryKeys.public('catalog'))).toEqual(['material'])
    // unscoped (placeholder, never populated) is evicted with protected cache; public survives
    expect(queryClient.getQueryData(queryKeys.unscoped('catalog'))).toBeUndefined()
    expect(sessionStore.getState().status).toBe('unauthenticated')
  })

  it('updates the authoritative session cache after a successful silent refresh retry', async () => {
    const { bundle, lifecycle, queryClient } = setupLifecycle()
    const refreshedSession: SessionResponse = {
      ...sessionFixture,
      role: createSessionRole({ name: 'Updated role' }),
      activeScope: createSessionScope({ scopeName: 'Updated scope' }),
      permissionCodes: ['document.read', 'document.post'],
    }
    let balanceCalls = 0

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.get(`${API_BASE_URL}/inventory/balances`, () => {
        balanceCalls += 1
        return balanceCalls === 1 ? new HttpResponse(null, { status: 401 }) : okJson({ items: [] })
      }),
    )

    await lifecycle.hydrate()
    queryClient.setQueryData(authSessionQueryKey, sessionFixture)
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        okJson({
          ...tokenResponse,
          accessToken: 'next-in-memory-token',
          session: refreshedSession,
        }),
      ),
    )

    await expect(bundle.client.get('/inventory/balances')).resolves.toBeDefined()

    expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(refreshedSession)
    expect(JSON.stringify(queryClient.getQueryData(authSessionQueryKey))).not.toContain(
      'next-in-memory-token',
    )
  })

  it('remembers the browser was signed in after a restore and forgets it on logout', async () => {
    const { lifecycle } = setupLifecycle()

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.post(`${API_BASE_URL}/auth/logout`, () => okJson({})),
    )

    await lifecycle.hydrate()
    expect(hasRememberedSession()).toBe(true)

    await lifecycle.logout()
    expect(hasRememberedSession()).toBe(false)
  })

  it('treats an invalid refresh as "no session", resolving without noise', async () => {
    const { lifecycle, queryClient, sessionStore } = setupLifecycle()
    rememberSession()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'USERS_INVALID_REFRESH_TOKEN' }, { status: 400 }),
      ),
    )

    // A rejected bootstrap promise is what the browser logs and what an errored
    // query refetches on remount, so the failure has to RESOLVE as "no session".
    await expect(lifecycle.hydrate()).resolves.toBeNull()
    expect(consoleError).not.toHaveBeenCalled()
    expect(sessionStore.getState().status).toBe('unauthenticated')
    // Removed, not left in an error state: there is no query to refetch.
    expect(queryClient.getQueryState(authSessionQueryKey)).toBeUndefined()
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    // Dropping the hint is what makes the next page load skip the request
    // instead of repeating a 400 the browser logs as an error.
    expect(hasRememberedSession()).toBe(false)
  })

  it('preserves the defensive no-assignment state only for the exact refresh domain error', async () => {
    const { lifecycle, sessionStore, queryClient } = setupLifecycle()

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'UserRoleScopes.NoAssignment' }, { status: 404 }),
      ),
    )

    await expect(lifecycle.hydrate()).resolves.toBeNull()
    expect(sessionStore.getState()).toMatchObject({
      status: 'unauthenticated',
      noAssignment: true,
    })
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'UserRoleScopes.OtherFailure' }, { status: 404 }),
      ),
    )
    await expect(lifecycle.hydrate()).resolves.toBeNull()
    expect(sessionStore.getState()).toMatchObject({
      status: 'unauthenticated',
      noAssignment: false,
    })
  })

  it('clears the no-assignment state when logout finalizes the local session', async () => {
    const { lifecycle, sessionStore } = setupLifecycle()
    sessionStore.getState().markNoAssignment()
    server.use(http.post(`${API_BASE_URL}/auth/logout`, () => okJson({})))

    await lifecycle.logout()

    expect(sessionStore.getState()).toMatchObject({
      status: 'unauthenticated',
      noAssignment: false,
    })
  })

  it('applies metadata-only remote updates without cache eviction, ignores stale ends, and does not echo', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle(sync)
    lifecycle.installLogin(tokenResponse)
    queryClient.setQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances'), [4])
    const metadataSession: SessionResponse = {
      ...sessionFixture,
      role: createSessionRole({ name: 'Updated display name' }),
    }
    sync.emit({ type: 'session-updated', session: metadataSession, at: Date.now() + 100 })

    await vi.waitFor(() =>
      expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(metadataSession),
    )
    expect(
      queryClient.getQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances')),
    ).toEqual([4])

    sync.emit({ type: 'session-ended', at: Date.now() - 100 })
    await Promise.resolve()
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(true)
    expect(sessionStore.getState().status).toBe('authenticated')
    expect(sync.publish).toHaveBeenCalledTimes(1)
  })

  it('does not apply a delayed remote update over a newer local login', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, queryClient, sessionStore } = setupLifecycle(sync)
    lifecycle.installLogin(tokenResponse)
    const setQuerySpy = vi.spyOn(queryClient, 'setQueryData')
    let release!: () => void
    const evictionGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(() => evictionGate)
    const remoteSession: SessionResponse = {
      ...sessionFixture,
      role: createSessionRole({ id: 'remote-role', name: 'Remote role' }),
    }
    sync.emit({ type: 'session-updated', session: remoteSession, at: Date.now() + 10_000 })
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled())

    const newerLogin: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'new-local-token',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'New local login' }),
      },
    }
    lifecycle.installLogin(newerLogin)
    expect(setQuerySpy).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(setQuerySpy).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(newerLogin.session),
    )
    expect(sessionStore.getState().status).toBe('authenticated')
    expect(sync.publish).toHaveBeenCalledTimes(2)
  })

  it('keeps a newer login intact when remote-end cache eviction is pending', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle(sync)
    lifecycle.installLogin(tokenResponse)
    const setQuerySpy = vi.spyOn(queryClient, 'setQueryData')
    let release!: () => void
    const evictionGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(() => evictionGate)
    sync.emit({ type: 'session-ended', at: Date.now() + 10_000 })
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled())

    const newerLogin: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'newer-remote-race-login-token',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'Login during end cleanup' }),
      },
    }
    lifecycle.installLogin(newerLogin)
    expect(setQuerySpy).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(setQuerySpy).toHaveBeenCalledTimes(2))
    await vi.waitFor(() =>
      expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(newerLogin.session),
    )

    const authorization = {
      value: '',
      set(_name: 'Authorization', value: string) {
        this.value = value
      },
      delete() {
        this.value = ''
      },
    }
    bundle.sessionAdapter.applyAuthorizationHeader(authorization)
    expect(authorization.value).toBe(`Bearer ${newerLogin.accessToken}`)
    expect(hasRememberedSession()).toBe(true)
    expect(sessionStore.getState()).toMatchObject({ status: 'authenticated', noAssignment: false })
    expect(sync.publish).toHaveBeenCalledTimes(2)
  })

  it('does not clear a newer login when hydration is rejected after supersession', async () => {
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle()
    let signalRefresh!: () => void
    let releaseRefresh!: () => void
    const refreshReached = new Promise<void>((resolve) => {
      signalRefresh = resolve
    })
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, async () => {
        signalRefresh()
        await refreshGate
        return apiJson({ code: 'USER_ROLE_SCOPES_NO_ASSIGNMENT' }, { status: 404 })
      }),
    )
    const hydration = lifecycle.hydrate()
    await refreshReached
    const newerLogin: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'login-wins-over-hydration',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'Login beats refresh' }),
      },
    }
    lifecycle.installLogin(newerLogin)
    releaseRefresh()

    await expect(hydration).resolves.toEqual(newerLogin.session)
    expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(newerLogin.session)
    expect(hasRememberedSession()).toBe(true)
    expect(sessionStore.getState()).toMatchObject({ status: 'authenticated', noAssignment: false })
    const authorization = {
      value: '',
      set(_name: 'Authorization', value: string) {
        this.value = value
      },
      delete() {
        this.value = ''
      },
    }
    bundle.sessionAdapter.applyAuthorizationHeader(authorization)
    expect(authorization.value).toBe(`Bearer ${newerLogin.accessToken}`)
  })

  it('does not mark no-assignment when login arrives during failed-hydration cleanup', async () => {
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle()
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'USER_ROLE_SCOPES_NO_ASSIGNMENT' }, { status: 404 }),
      ),
    )
    let release!: () => void
    const cleanupGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(() => cleanupGate)
    const setQuerySpy = vi.spyOn(queryClient, 'setQueryData')
    const hydration = lifecycle.hydrate()
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled())

    const newerLogin: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'login-during-no-assignment-cleanup',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'Login during refresh cleanup' }),
      },
    }
    lifecycle.installLogin(newerLogin)
    expect(setQuerySpy).toHaveBeenCalledTimes(1)
    release()
    await vi.waitFor(() => expect(setQuerySpy).toHaveBeenCalledTimes(2))

    await expect(hydration).resolves.toEqual(newerLogin.session)
    expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(newerLogin.session)
    expect(sessionStore.getState()).toMatchObject({ status: 'authenticated', noAssignment: false })
    expect(hasRememberedSession()).toBe(true)
    const authorization = {
      value: '',
      set(_name: 'Authorization', value: string) {
        this.value = value
      },
      delete() {
        this.value = ''
      },
    }
    bundle.sessionAdapter.applyAuthorizationHeader(authorization)
    expect(authorization.value).toBe(`Bearer ${newerLogin.accessToken}`)
  })

  it('runs logout cleanup in its own epoch after overlapping remote-end cleanup and login', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle(sync)
    server.use(http.post(`${API_BASE_URL}/auth/logout`, () => okJson({})))
    lifecycle.installLogin(tokenResponse)
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries')
    const removeSpy = vi.spyOn(queryClient, 'removeQueries')
    let release!: () => void
    const cleanupGate = new Promise<void>((resolve) => {
      release = resolve
    })
    cancelSpy.mockImplementation(() => cleanupGate)
    sync.emit({ type: 'session-ended', at: Date.now() + 10_000 })
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(1))

    const login: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'login-then-logout-token',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'Will be logged out' }),
      },
    }
    lifecycle.installLogin(login)
    const logout = lifecycle.logout()
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalledTimes(2))
    release()
    await logout
    await vi.waitFor(() => expect(removeSpy).toHaveBeenCalled())

    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    expect(hasRememberedSession()).toBe(false)
    expect(sessionStore.getState()).toMatchObject({
      status: 'unauthenticated',
      noAssignment: false,
    })
  })

  it('invalidates an in-flight refresh before logout cache eviction and clears the target session', async () => {
    const { lifecycle, bundle, queryClient, sessionStore } = setupLifecycle()
    let signalRefresh!: () => void
    let releaseRefresh!: () => void
    const refreshReached = new Promise<void>((resolve) => {
      signalRefresh = resolve
    })
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let logoutAuthorization: string | null = null
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, async () => {
        signalRefresh()
        await refreshGate
        return okJson(tokenResponse)
      }),
      http.post(`${API_BASE_URL}/auth/logout`, ({ request }) => {
        logoutAuthorization = request.headers.get('Authorization')
        return okJson({})
      }),
    )
    lifecycle.installLogin(tokenResponse)
    queryClient.setQueryData(authSessionQueryKey, sessionFixture)
    let releaseCleanup!: () => void
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve
    })
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries').mockImplementation(() => cleanupGate)
    const refresh = bundle.sessionAdapter.refreshSession()
    await refreshReached

    const logout = lifecycle.logout()
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled())
    releaseRefresh()
    await expect(refresh).rejects.toMatchObject({ name: 'SessionEndedError' })
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)

    releaseCleanup()
    await logout
    expect(logoutAuthorization).toBe('Bearer in-memory-refresh-token')
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    expect(hasRememberedSession()).toBe(false)
    expect(sessionStore.getState()).toMatchObject({
      status: 'unauthenticated',
      noAssignment: false,
    })
  })

  it('ignores a remote end that is stale against the current ended timestamp without echoing', async () => {
    const sync = createLifecycleSync()
    const { bundle, sessionStore } = setupLifecycle(sync)
    bundle.sessionAdapter.installTokenResponse(tokenResponse)
    const expireSpy = vi.spyOn(bundle.sessionAdapter, 'expireSession')
    const endAt = Date.now() + 10_000
    sync.emit({ type: 'session-ended', at: endAt })
    await vi.waitFor(() => expect(expireSpy).toHaveBeenCalledTimes(1))
    expect(sessionStore.getState().status).toBe('unauthenticated')

    sync.emit({ type: 'session-ended', at: endAt - 1 })
    await Promise.resolve()
    expect(expireSpy).toHaveBeenCalledTimes(1)
    expect(sync.publish).not.toHaveBeenCalled()
  })

  it('serializes a submitted login behind logout and honors an END received during the transaction', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, sessionStore } = setupLifecycle(sync)
    let releaseLogout!: () => void
    const logoutGate = new Promise<void>((resolve) => {
      releaseLogout = resolve
    })
    let loginCalls = 0
    server.use(
      http.post(`${API_BASE_URL}/auth/logout`, async () => {
        await logoutGate
        return okJson({})
      }),
      http.post(`${API_BASE_URL}/auth/login`, () => {
        loginCalls += 1
        return okJson(tokenResponse)
      }),
    )
    lifecycle.installLogin(tokenResponse)
    const logout = lifecycle.logout()
    const submittedDuringLogout = lifecycle.submitLogin({ username: 'a', password: 'secret' })
    sync.emit({ type: 'session-ended', at: Date.now() + 10_000 })
    releaseLogout()
    await logout

    await expect(submittedDuringLogout).rejects.toMatchObject({ name: 'SessionEndedError' })
    expect(loginCalls).toBe(0)
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(sessionStore.getState().status).toBe('unauthenticated')

    const laterLogin = await lifecycle.submitLogin({ username: 'a', password: 'secret' })
    lifecycle.installLoginAttempt(laterLogin.response, laterLogin.attempt)
    expect(loginCalls).toBe(1)
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(true)
    expect(sessionStore.getState().status).toBe('authenticated')
  })

  it('rejects a login response whose attempt was superseded by logout and installs nothing', async () => {
    const { lifecycle, bundle, sessionStore } = setupLifecycle()
    let signalLogin!: () => void
    let releaseLogin!: () => void
    const loginReached = new Promise<void>((resolve) => {
      signalLogin = resolve
    })
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve
    })
    server.use(
      http.post(`${API_BASE_URL}/auth/login`, async () => {
        signalLogin()
        await loginGate
        return okJson(tokenResponse)
      }),
      http.post(`${API_BASE_URL}/auth/logout`, () => okJson({})),
    )
    const attempt = lifecycle.submitLogin({ username: 'a', password: 'secret' })
    await loginReached
    await lifecycle.logout()
    releaseLogin()

    // The discarded response is never handed to the caller, so no install
    // attempt is even possible for the superseded login.
    await expect(attempt).rejects.toMatchObject({ name: 'SessionEndedError' })
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(sessionStore.getState().status).toBe('unauthenticated')
  })

  it('does not let an END received before a queued login attempt invalidate that attempt', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, sessionStore } = setupLifecycle(sync)
    server.use(http.post(`${API_BASE_URL}/auth/login`, () => okJson(tokenResponse)))

    sync.emit({ type: 'session-ended', at: Date.now() - 1 })
    const attempt = await lifecycle.submitLogin({ username: 'a', password: 'secret' })
    lifecycle.installLoginAttempt(attempt.response, attempt.attempt)

    expect(bundle.sessionAdapter.hasAccessToken()).toBe(true)
    expect(sessionStore.getState().status).toBe('authenticated')
  })

  it('rejects a response when a newer END arrives after logout settles and installs nothing', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, sessionStore } = setupLifecycle(sync)
    let releaseLogin!: () => void
    let signalLogin!: () => void
    const loginReached = new Promise<void>((resolve) => {
      signalLogin = resolve
    })
    const loginGate = new Promise<void>((resolve) => {
      releaseLogin = resolve
    })
    server.use(
      http.post(`${API_BASE_URL}/auth/logout`, () => okJson({})),
      http.post(`${API_BASE_URL}/auth/login`, async () => {
        signalLogin()
        await loginGate
        return okJson(tokenResponse)
      }),
    )

    await lifecycle.logout()
    const pending = lifecycle.submitLogin({ username: 'a', password: 'secret' })
    await loginReached
    const endAt = Date.now() + 10_000
    sync.emit({ type: 'session-ended', at: endAt })
    releaseLogin()

    await expect(pending).rejects.toMatchObject({ name: 'SessionEndedError' })
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(sessionStore.getState().status).toBe('unauthenticated')
  })

  it('fences the response-to-install gap synchronously when END arrives', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, sessionStore } = setupLifecycle(sync)
    server.use(http.post(`${API_BASE_URL}/auth/login`, () => okJson(tokenResponse)))

    const attempt = await lifecycle.submitLogin({ username: 'a', password: 'secret' })
    sync.emit({ type: 'session-ended', at: Date.now() + 1 })
    lifecycle.installLoginAttempt(attempt.response, attempt.attempt)

    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(sessionStore.getState().status).not.toBe('authenticated')
  })

  it('fails closed when END timestamp ties the login attempt start', async () => {
    const sync = createLifecycleSync()
    const { lifecycle, bundle, sessionStore } = setupLifecycle(sync)
    server.use(http.post(`${API_BASE_URL}/auth/login`, () => okJson(tokenResponse)))
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)

    const attempt = await lifecycle.submitLogin({ username: 'a', password: 'secret' })
    sync.emit({ type: 'session-ended', at: 1_700_000_000_000 })
    lifecycle.installLoginAttempt(attempt.response, attempt.attempt)

    expect(bundle.sessionAdapter.hasAccessToken()).toBe(false)
    expect(sessionStore.getState().status).not.toBe('authenticated')
  })

  it('dispatches a newer login after logout rejects while preserving logout rejection', async () => {
    const { lifecycle, bundle, sessionStore } = setupLifecycle()
    let loginCalls = 0
    server.use(
      http.post(`${API_BASE_URL}/auth/logout`, () => HttpResponse.error()),
      http.post(`${API_BASE_URL}/auth/login`, () => {
        loginCalls += 1
        return okJson(tokenResponse)
      }),
    )

    const logout = lifecycle.logout()
    const pendingLogin = lifecycle.submitLogin({ username: 'a', password: 'secret' })
    await expect(logout).rejects.toBeTruthy()
    const attempt = await pendingLogin
    lifecycle.installLoginAttempt(attempt.response, attempt.attempt)

    expect(loginCalls).toBe(1)
    expect(bundle.sessionAdapter.hasAccessToken()).toBe(true)
    expect(sessionStore.getState().status).toBe('authenticated')
  })

  it('serializes logout behind an in-flight refresh on the same exclusive web lock', async () => {
    const lockRequests: { name: string; mode: string }[] = []
    let lockTail = Promise.resolve()
    const fakeLocks = {
      request: (name: string, options: { mode: string }, callback: () => Promise<unknown>) => {
        lockRequests.push({ name, mode: options.mode })
        const run = lockTail.then(() => callback())
        lockTail = run.then(
          () => undefined,
          () => undefined,
        )
        return run
      },
    } as unknown as LockManager
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks })

    const entered: string[] = []
    let activeCookieRequests = 0
    let maximumActiveCookieRequests = 0
    const enter = (label: string) => {
      activeCookieRequests += 1
      maximumActiveCookieRequests = Math.max(maximumActiveCookieRequests, activeCookieRequests)
      entered.push(label)
    }
    const leave = () => {
      activeCookieRequests -= 1
    }
    let releaseRefresh!: () => void
    let signalRefreshEntered!: () => void
    const refreshEntered = new Promise<void>((resolve) => (signalRefreshEntered = resolve))
    const refreshGate = new Promise<void>((resolve) => (releaseRefresh = resolve))

    try {
      const { lifecycle } = setupLifecycle()
      server.use(
        http.post(`${API_BASE_URL}/auth/refresh`, async () => {
          enter('refresh')
          signalRefreshEntered()
          await refreshGate
          leave()
          return okJson(tokenResponse)
        }),
        http.post(`${API_BASE_URL}/auth/logout`, () => {
          enter('logout')
          leave()
          return okJson({})
        }),
      )
      lifecycle.installLogin(tokenResponse)

      // Refresh holds the lock; logout must queue behind it instead of
      // dispatching its cookie-clearing request concurrently.
      const hydration = lifecycle.hydrate()
      await refreshEntered
      const logout = lifecycle.logout()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(entered).toEqual(['refresh'])
      releaseRefresh()
      await expect(hydration).resolves.toBeNull()
      await logout

      expect(entered).toEqual(['refresh', 'logout'])
      expect(maximumActiveCookieRequests).toBe(1)
      expect(lockRequests.length).toBeGreaterThanOrEqual(2)
      expect(lockRequests.every((request) => request.name === 'eiams.auth.refresh')).toBe(true)
      expect(lockRequests.every((request) => request.mode === 'exclusive')).toBe(true)
    } finally {
      if (originalLocks) {
        Object.defineProperty(navigator, 'locks', originalLocks)
      } else {
        Reflect.deleteProperty(navigator, 'locks')
      }
    }
  })

  it('serializes refresh behind an in-flight login on the same exclusive web lock', async () => {
    const lockRequests: { name: string; mode: string }[] = []
    let lockTail = Promise.resolve()
    const fakeLocks = {
      request: (name: string, options: { mode: string }, callback: () => Promise<unknown>) => {
        lockRequests.push({ name, mode: options.mode })
        const run = lockTail.then(() => callback())
        lockTail = run.then(
          () => undefined,
          () => undefined,
        )
        return run
      },
    } as unknown as LockManager
    const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
    Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks })

    const entered: string[] = []
    let activeCookieRequests = 0
    let maximumActiveCookieRequests = 0
    const enter = (label: string) => {
      activeCookieRequests += 1
      maximumActiveCookieRequests = Math.max(maximumActiveCookieRequests, activeCookieRequests)
      entered.push(label)
    }
    const leave = () => {
      activeCookieRequests -= 1
    }
    let releaseLogin!: () => void
    let signalLoginEntered!: () => void
    const loginEntered = new Promise<void>((resolve) => (signalLoginEntered = resolve))
    const loginGate = new Promise<void>((resolve) => (releaseLogin = resolve))

    try {
      const { lifecycle, sessionStore } = setupLifecycle()
      server.use(
        http.post(`${API_BASE_URL}/auth/login`, async () => {
          enter('login')
          signalLoginEntered()
          await loginGate
          leave()
          return okJson(tokenResponse)
        }),
        http.post(`${API_BASE_URL}/auth/refresh`, () => {
          enter('refresh')
          leave()
          return okJson(tokenResponse)
        }),
      )
      lifecycle.installLogin(tokenResponse)

      // Login holds the lock; refresh must queue behind it instead of
      // rotating the cookie concurrently with the login response.
      const submitted = lifecycle.submitLogin({ username: 'a', password: 'secret' })
      await loginEntered
      const hydration = lifecycle.hydrate()
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(entered).toEqual(['login'])
      releaseLogin()
      const attempt = await submitted
      await expect(hydration).resolves.toEqual(sessionFixture)
      lifecycle.installLoginAttempt(attempt.response, attempt.attempt)
      expect(sessionStore.getState().status).toBe('authenticated')

      expect(entered).toEqual(['login', 'refresh'])
      expect(maximumActiveCookieRequests).toBe(1)
      expect(lockRequests.length).toBeGreaterThanOrEqual(2)
      expect(lockRequests.every((request) => request.name === 'eiams.auth.refresh')).toBe(true)
      expect(lockRequests.every((request) => request.mode === 'exclusive')).toBe(true)
    } finally {
      if (originalLocks) {
        Object.defineProperty(navigator, 'locks', originalLocks)
      } else {
        Reflect.deleteProperty(navigator, 'locks')
      }
    }
  })

  it('marks no-assignment when silent refresh fails with the exact no-assignment error', async () => {
    const { bundle, lifecycle, queryClient, sessionStore } = setupLifecycle()
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.get(`${API_BASE_URL}/inventory/balances`, () => new HttpResponse(null, { status: 401 })),
    )
    await lifecycle.hydrate()
    queryClient.setQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances'), [10])

    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'USER_ROLE_SCOPES_NO_ASSIGNMENT' }, { status: 404 }),
      ),
    )

    await expect(bundle.client.get('/inventory/balances')).rejects.toMatchObject({
      response: { status: 404 },
    })
    await vi.waitFor(() =>
      expect(sessionStore.getState()).toMatchObject({
        status: 'unauthenticated',
        noAssignment: true,
      }),
    )
    expect(queryClient.getQueryData(authSessionQueryKey)).toBeUndefined()
    expect(
      queryClient.getQueryData(queryKeys.scoped({ kind: 'warehouse', id: 'wh-1' }, 'balances')),
    ).toBeUndefined()
  })

  it('does not mark no-assignment when silent refresh fails with a different domain error', async () => {
    const { bundle, lifecycle, sessionStore } = setupLifecycle()
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.get(`${API_BASE_URL}/inventory/balances`, () => new HttpResponse(null, { status: 401 })),
    )
    await lifecycle.hydrate()
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () =>
        apiJson({ code: 'UserRoleScopes.OtherFailure' }, { status: 404 }),
      ),
    )

    await expect(bundle.client.get('/inventory/balances')).rejects.toMatchObject({
      response: { status: 404 },
    })
    await vi.waitFor(() =>
      expect(sessionStore.getState()).toMatchObject({
        status: 'unauthenticated',
        noAssignment: false,
      }),
    )
  })

  it('keeps a newer login intact when silent refresh fails with the exact no-assignment error', async () => {
    const { bundle, lifecycle, queryClient, sessionStore } = setupLifecycle()
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, () => okJson(tokenResponse)),
      http.get(`${API_BASE_URL}/inventory/balances`, () => new HttpResponse(null, { status: 401 })),
    )
    await lifecycle.hydrate()

    let releaseRefresh!: () => void
    let signalRefreshEntered!: () => void
    const refreshEntered = new Promise<void>((resolve) => (signalRefreshEntered = resolve))
    const refreshGate = new Promise<void>((resolve) => (releaseRefresh = resolve))
    server.use(
      http.post(`${API_BASE_URL}/auth/refresh`, async () => {
        signalRefreshEntered()
        await refreshGate
        return apiJson({ code: 'USER_ROLE_SCOPES_NO_ASSIGNMENT' }, { status: 404 })
      }),
    )
    const request = bundle.client.get('/inventory/balances')
    await refreshEntered

    const newerLogin: AuthTokenResponse = {
      ...tokenResponse,
      accessToken: 'login-wins-over-silent-refresh',
      session: {
        ...sessionFixture,
        user: createSessionUser({ firstName: 'Login beats silent refresh' }),
      },
    }
    lifecycle.installLogin(newerLogin)
    releaseRefresh()

    await expect(request).rejects.toMatchObject({ name: 'SessionEndedError' })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(queryClient.getQueryData(authSessionQueryKey)).toEqual(newerLogin.session)
    expect(sessionStore.getState()).toMatchObject({ status: 'authenticated', noAssignment: false })
    const authorization = {
      value: '',
      set(_name: 'Authorization', value: string) {
        this.value = value
      },
      delete() {
        this.value = ''
      },
    }
    bundle.sessionAdapter.applyAuthorizationHeader(authorization)
    expect(authorization.value).toBe(`Bearer ${newerLogin.accessToken}`)
  })
})
