import { readTransportError } from '@/shared/api/envelope'
import type { AuthTokenResponse, SessionResponse } from '@/shared/auth/session.types'

export type SessionAdapterEvent =
  | Readonly<{
      type: 'session-refreshed'
      session: SessionResponse
    }>
  | Readonly<{
      type: 'session-expired'
      reason?: 'refresh-failed' | 'remote'
      /** HTTP status of a failed refresh, when the failure was an HTTP response. */
      httpStatus?: number
      /** Normalized wire error code of a failed refresh, when one was sent. */
      errorCode?: string | null
    }>

export type SessionAdapterListener = (event: SessionAdapterEvent) => void

export type RefreshSessionRequest = () => Promise<AuthTokenResponse>

export interface AuthorizationHeaderTarget {
  set: (name: 'Authorization', value: string) => void
  delete: (name: 'Authorization') => void
}

export interface SessionAdapter {
  applyAuthorizationHeader: (headers: AuthorizationHeaderTarget) => void
  installTokenResponse: (response: AuthTokenResponse) => SessionResponse
  beginLogout: () => string | null
  /** True while this runtime holds a session credential (login or restore). */
  hasAccessToken: () => boolean
  getAuthorizationContext: () => string | null
  clearAccessToken: () => void
  refreshSession: () => Promise<SessionResponse>
  subscribe: (listener: SessionAdapterListener) => () => void
  expireSession: () => void
}

/**
 * Owns the access credential for one browser runtime.
 *
 * The token deliberately lives only in this closure. Consumers can install a
 * contract response after login, apply it to transport, or clear it on logout;
 * no persistence or framework state is involved.
 */
export class SessionEndedError extends Error {
  constructor() {
    super('The session ended while refresh was in progress')
    this.name = 'SessionEndedError'
  }
}

export function createSessionAdapter(
  refreshRequest: RefreshSessionRequest,
  runExclusive: <T>(task: () => Promise<T>) => Promise<T> = (task) => task(),
): SessionAdapter {
  let accessToken: AuthTokenResponse['accessToken'] | null = null
  let authorizationContext: string | null = null
  let refreshInFlight: Promise<SessionResponse> | null = null
  const listeners = new Set<SessionAdapterListener>()
  let generation = 0
  let logoutInProgress = false

  const publish = (event: SessionAdapterEvent) => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // Integration observers must not replace the transport's Axios result.
      }
    }
  }

  const installTokenResponse = (response: AuthTokenResponse) => {
    generation += 1
    logoutInProgress = false
    accessToken = response.accessToken
    // The authorization context names the principal and the assignment the
    // credential was issued for. Permission codes are deliberately excluded:
    // a refresh may rotate them (and the token) for the same principal, and
    // replaying the original request under that fresh credential is safe
    // because the server re-authorizes it. A different user, role, or scope
    // changes the context and blocks replay across identities.
    authorizationContext = JSON.stringify([
      response.session.user.id,
      response.session.role.id,
      response.session.activeScope.scopeType,
      response.session.activeScope.scopeId,
    ])
    return response.session
  }

  const refreshSession = () => {
    if (logoutInProgress) {
      return Promise.reject(new SessionEndedError())
    }
    if (refreshInFlight) {
      return refreshInFlight
    }

    const startGeneration = generation
    const request = Promise.resolve().then(() =>
      runExclusive(() => {
        if (generation !== startGeneration) throw new SessionEndedError()
        return refreshRequest()
      }),
    )
    const settledRequest = request.then(
      (response) => {
        if (generation !== startGeneration) throw new SessionEndedError()
        const session = installTokenResponse(response)
        publish({ type: 'session-refreshed', session })
        return session
      },
      (error: unknown) => {
        if (generation !== startGeneration) {
          throw new SessionEndedError()
        }
        accessToken = null
        authorizationContext = null
        const transportError = readTransportError(error)
        publish({
          type: 'session-expired',
          reason: 'refresh-failed',
          ...(transportError
            ? { httpStatus: transportError.status, errorCode: transportError.code }
            : {}),
        })
        throw error
      },
    )

    refreshInFlight = settledRequest.finally(() => {
      refreshInFlight = null
    })

    return refreshInFlight
  }

  return {
    applyAuthorizationHeader: (headers) => {
      if (accessToken) {
        headers.set('Authorization', `Bearer ${accessToken}`)
      } else {
        headers.delete('Authorization')
      }
    },
    installTokenResponse,
    beginLogout: () => {
      const capturedToken = accessToken
      generation += 1
      logoutInProgress = true
      accessToken = null
      authorizationContext = null
      return capturedToken
    },
    hasAccessToken: () => accessToken !== null,
    getAuthorizationContext: () => authorizationContext,
    clearAccessToken: () => {
      generation += 1
      accessToken = null
      authorizationContext = null
    },
    expireSession: () => {
      generation += 1
      accessToken = null
      authorizationContext = null
      publish({ type: 'session-expired', reason: 'remote' })
    },
    refreshSession,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
