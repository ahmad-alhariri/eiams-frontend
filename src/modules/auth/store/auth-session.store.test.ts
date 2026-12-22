import { describe, expect, it, vi } from 'vitest'

import { createAuthSessionStore } from '@/modules/auth/store/auth-session.store'
import type {
  SessionAdapter,
  SessionAdapterEvent,
  SessionAdapterListener,
} from '@/shared/services/session-adapter'
import type { AuthTokenResponse, SessionResponse } from '@/modules/auth/types/session.types'

const sessionFixture: SessionResponse = {
  user: {
    id: '10000000-0000-4000-8000-000000000001',
    email: 'warehouse.keeper@eiams.local',
    firstName: 'أمين',
    lastName: 'المستودع',
    employeeId: null,
    employeeName: null,
  },
  role: {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'WarehouseKeeper',
    nameAr: 'أمين مستودع',
    description: null,
  },
  permissionCodes: ['document.create'],
  activeScope: {
    scopeType: 'Enterprise',
    scopeId: null,
    scopeName: 'الهيئة',
  },
}

const tokenResponse: AuthTokenResponse = {
  accessToken: 'memory-only-token',
  expiresInSeconds: 300,
  session: sessionFixture,
}

function createSessionAdapterStub() {
  const listeners = new Set<SessionAdapterListener>()
  let hasToken = false
  const adapter: SessionAdapter = {
    applyAuthorizationHeader: vi.fn(),
    installTokenResponse: vi.fn(() => {
      hasToken = true
      return sessionFixture
    }),
    beginLogout: vi.fn(() => {
      hasToken = false
      return null
    }),
    hasAccessToken: () => hasToken,
    getAuthorizationContext: () => (hasToken ? 'test-context' : null),
    clearAccessToken: vi.fn(() => {
      hasToken = false
    }),
    expireSession: vi.fn(() => {
      hasToken = false
    }),
    refreshSession: vi.fn(async () => sessionFixture),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  return {
    adapter,
    emit(event: SessionAdapterEvent) {
      for (const listener of listeners) {
        listener(event)
      }
    },
  }
}

describe('auth session store', () => {
  it('starts in an initializing state without copying server session data', () => {
    const { adapter } = createSessionAdapterStub()
    const store = createAuthSessionStore(adapter)

    expect(store.getState()).toMatchObject({ status: 'initializing' })
    expect(store.getState()).not.toHaveProperty('session')
    expect(store.getState()).not.toHaveProperty('user')
    expect(store.getState()).not.toHaveProperty('permissionCodes')
  })

  it('installs a successful login only through the credential adapter', () => {
    const { adapter } = createSessionAdapterStub()
    const store = createAuthSessionStore(adapter)

    store.getState().installLogin(tokenResponse)

    expect(adapter.installTokenResponse).toHaveBeenCalledWith(tokenResponse)
    expect(store.getState().status).toBe('authenticated')
  })

  it('updates UI lifecycle state from adapter refresh and expiry events', () => {
    const { adapter, emit } = createSessionAdapterStub()
    const store = createAuthSessionStore(adapter)

    emit({ type: 'session-refreshed', session: sessionFixture })
    expect(store.getState().status).toBe('authenticated')

    emit({ type: 'session-expired' })
    expect(adapter.clearAccessToken).not.toHaveBeenCalled()
    expect(store.getState().status).toBe('unauthenticated')
  })

  it('clears the adapter-owned token when the lifecycle explicitly ends', () => {
    const { adapter } = createSessionAdapterStub()
    const store = createAuthSessionStore(adapter)

    store.getState().clearSession()

    expect(adapter.clearAccessToken).toHaveBeenCalledTimes(1)
    expect(store.getState().status).toBe('unauthenticated')
  })
})
