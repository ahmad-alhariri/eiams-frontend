import type { QueryClient, QueryKey } from '@tanstack/react-query'

import { SCOPED_PREFIX, UNSCOPED_PREFIX } from '@/shared/services/query-keys'
import type { AuthService } from '@/modules/auth/services/auth.service'
import type { AuthSessionStore } from '@/modules/auth/store/auth-session.store'
import { SessionEndedError, type SessionAdapter } from '@/shared/services/session-adapter'
import type { SessionSync, SessionSyncMessage } from '@/shared/services/session-sync'
import type {
  AuthTokenResponse,
  LoginRequest,
  SessionResponse,
} from '@/modules/auth/types/session.types'
import { readTransportError } from '@/shared/api/envelope'

/** The sole cached server projection of the signed-in EIAMS session. */
export const authSessionQueryKey = ['auth', 'session'] as const

/**
 * The device-level "this browser has signed in" hint.
 *
 * The refresh cookie is HttpOnly (`Web.Api/Infrastructure/AuthCookies.cs`), so
 * no browser API can say whether one exists. Without a hint the only way to
 * find out is to call `/auth/refresh`, and for a first-time visitor that
 * answers 400 USERS_INVALID_REFRESH_TOKEN — which the browser logs as a console
 * error and the backend logs as a rejected refresh request, not as a CORS
 * policy failure: the backend registers no CORS policy at all
 * (`Web.Api/Program.cs`), and a cross-site `/auth/refresh` is refused by the
 * refresh-cookie origin check
 * (`Web.Api/Infrastructure/RefreshTokenTransport.cs`) instead. The hint never
 * proves a session: a restore still needs a successful refresh. It is also
 * required, so a browser whose local storage was cleared while its cookie
 * survives has to sign in again. It is written on login and on a successful
 * restore, and dropped whenever the local session is cleared.
 */
const SESSION_HINT_STORAGE_KEY = 'eiams.auth.has-session'

export function hasRememberedSession(): boolean {
  try {
    return window.localStorage.getItem(SESSION_HINT_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function rememberSession(): void {
  try {
    window.localStorage.setItem(SESSION_HINT_STORAGE_KEY, '1')
  } catch {
    // Storage can be unavailable (private mode). The hint is only an
    // optimisation: without it the next load asks the server once.
  }
}

function forgetSession(): void {
  try {
    window.localStorage.removeItem(SESSION_HINT_STORAGE_KEY)
  } catch {
    // See rememberSession: there is nothing to recover when storage is off.
  }
}

function isProtectedQuery(queryKey: QueryKey): boolean {
  const namespace = queryKey[0]
  return namespace === 'auth' || namespace === SCOPED_PREFIX || namespace === UNSCOPED_PREFIX
}

/**
 * Clears session-derived and scope-bound data while intentionally retaining
 * explicitly public reference data. This prevents a revoked session from
 * briefly showing data fetched under its prior authorization context.
 */
export async function clearProtectedAuthCache(queryClient: QueryClient): Promise<void> {
  const queryFilter = {
    predicate: (query: { queryKey: QueryKey }) => isProtectedQuery(query.queryKey),
  }

  try {
    await queryClient.cancelQueries(queryFilter)
  } finally {
    queryClient.removeQueries(queryFilter)
  }
}

export interface AuthSessionLifecycleDependencies {
  authService: Pick<AuthService, 'logout' | 'login'>
  queryClient: QueryClient
  sessionAdapter: SessionAdapter
  sessionStore: AuthSessionStore
  // When cross-tab sync is wired, its Web Lock must come with it: login,
  // logout, and refresh all mutate the shared refresh cookie and serialize
  // on that one lock. A sync without runExclusive would silently run the
  // lifecycle's cookie-mutating requests unlocked beside a locked refresh.
  sessionSync?: Pick<SessionSync, 'publish' | 'subscribe' | 'runExclusive'>
}

export interface AuthSessionLifecycle {
  /** Resolves with the restored session, or `null` when this browser has none. */
  hydrate: () => Promise<SessionResponse | null>
  installLogin: (response: AuthTokenResponse) => void
  submitLogin: (request: LoginRequest) => Promise<{ response: AuthTokenResponse; attempt: number }>
  installLoginAttempt: (response: AuthTokenResponse, attempt: number) => void
  logout: () => Promise<void>
}

/**
 * Coordinates the boundaries that own a session lifecycle without copying the
 * server session projection into Zustand. Refresh remains adapter-owned;
 * the returned projection lives only in the TanStack Query cache.
 */
export function createAuthSessionLifecycle({
  authService,
  queryClient,
  sessionAdapter,
  sessionStore,
  sessionSync,
}: AuthSessionLifecycleDependencies): AuthSessionLifecycle {
  const localClearsInFlight = new Map<number, Promise<void>>()
  let serialQueue: Promise<void> = Promise.resolve()
  let lastLoginAt = 0
  let endedAt = 0
  let lastUpdateAt = 0
  let transitionEpoch = 0
  let localSession: SessionResponse | null = null
  let localSessionEpoch = 0
  let latestLogoutEpoch = -1
  let logoutInFlight: Promise<void> | null = null
  let loginAttempt = 0
  let invalidatedLoginAttempt = 0
  let installedLoginAttempt = 0
  let pendingLoginAttempt: { generation: number; startedAt: number } | null = null
  const logoutBarrier = () => (logoutInFlight ?? Promise.resolve()).catch(() => undefined)
  const now = () => Date.now()

  const invalidateAttemptsEndedBy = (at: number, throughAttempt: number) => {
    const pending = pendingLoginAttempt
    // A timestamp tie is ambiguous across tabs, so fail closed for that
    // attempt. The generation snapshot prevents queued old ENDs reaching
    // attempts submitted after the END was received.
    if (pending && pending.generation <= throughAttempt && at >= pending.startedAt) {
      invalidatedLoginAttempt = Math.max(invalidatedLoginAttempt, pending.generation)
    }
  }

  const clearLocalSession = () => {
    const clearingEpoch = transitionEpoch
    const currentClear = localClearsInFlight.get(clearingEpoch)
    if (currentClear) return currentClear

    const clear = (async () => {
      try {
        await clearProtectedAuthCache(queryClient)
      } finally {
        if (transitionEpoch !== clearingEpoch) {
          if (!logoutInFlight) {
            const newerLogout = latestLogoutEpoch > clearingEpoch
            const newerLoginAfterLogout = localSessionEpoch > latestLogoutEpoch
            if (
              (!newerLogout || newerLoginAfterLogout) &&
              sessionAdapter.hasAccessToken() &&
              localSession
            ) {
              queryClient.setQueryData(authSessionQueryKey, localSession)
              sessionStore.getState().markAuthenticated()
            }
          }
        } else {
          // Any clear means the browser no longer has a session to restore, so a
          // later load must not ask `/auth/refresh` for one.
          forgetSession()
          localSession = null
          sessionStore.getState().clearSession()
        }
      }
    })()

    const trackedClear = clear.finally(() => {
      if (localClearsInFlight.get(clearingEpoch) === trackedClear) {
        localClearsInFlight.delete(clearingEpoch)
      }
    })
    localClearsInFlight.set(clearingEpoch, trackedClear)

    return trackedClear
  }

  sessionAdapter.subscribe((event) => {
    if (event.type === 'session-refreshed') {
      transitionEpoch += 1
      localSession = event.session
      localSessionEpoch = transitionEpoch
      queryClient.setQueryData(authSessionQueryKey, event.session)
      lastUpdateAt = now()
      sessionSync?.publish({ type: 'session-updated', session: event.session })
      return
    }

    transitionEpoch += 1
    endedAt = Math.max(endedAt, now())
    localSession = null
    if (event.reason !== 'remote') sessionSync?.publish({ type: 'session-ended' })
    if (event.type === 'session-expired') {
      // A refresh can fail while an unrelated protected query is in flight.
      // The adapter owns the credential, so this bridge owns the matching
      // query-cache eviction required by D-AUTH-01. The adapter's synchronous
      // notification cannot await cleanup; the shared promise still coalesces
      // it with hydrate/logout cleanup without leaking a rejection.
      const eventEpoch = transitionEpoch
      const clearing = clearLocalSession()
      if (
        event.reason === 'refresh-failed' &&
        event.httpStatus === 404 &&
        event.errorCode === 'USER_ROLE_SCOPES_NO_ASSIGNMENT'
      ) {
        // Silent refresh (a protected request's 401 retry) reaches the same
        // no-assignment outcome as hydration, but hydrate() never sees this
        // error. Mark it only once cleanup settles and only while no newer
        // login or session update has landed (the hydration fallback): the
        // epoch captured here is stale the moment one does.
        const markNoAssignmentIfCurrent = () => {
          if (transitionEpoch === eventEpoch) {
            sessionStore.getState().markNoAssignment()
          }
        }
        void clearing.then(markNoAssignmentIfCurrent, markNoAssignmentIfCurrent)
      }
    }
  })

  sessionSync?.subscribe((message: SessionSyncMessage) => {
    if (message.type === 'session-ended') {
      invalidateAttemptsEndedBy(message.at, loginAttempt)
      if (logoutInFlight) {
        endedAt = Math.max(endedAt, message.at)
        return
      }
    }
    const generationAtReceipt = loginAttempt
    serialQueue = serialQueue
      .then(async () => {
        if (message.type === 'session-ended') {
          if (installedLoginAttempt > generationAtReceipt) return
          if (logoutInFlight) {
            endedAt = Math.max(endedAt, message.at)
            invalidateAttemptsEndedBy(message.at, generationAtReceipt)
            return
          }
          if (message.at <= endedAt || message.at <= lastLoginAt) return
          transitionEpoch += 1
          endedAt = Math.max(endedAt, message.at)
          sessionAdapter.expireSession()
          await clearLocalSession()
          return
        }
        if (
          message.at <= endedAt ||
          message.at <= lastLoginAt ||
          message.at <= lastUpdateAt ||
          !sessionAdapter.hasAccessToken()
        )
          return
        const current = queryClient.getQueryData<SessionResponse>(authSessionQueryKey)
        if (current && current.user.id !== message.session.user.id) return
        const transitionAtStart = transitionEpoch
        const fingerprint = (session: SessionResponse) =>
          JSON.stringify([
            session.user.id,
            session.role.id,
            session.activeScope.scopeType,
            session.activeScope.scopeId,
            [...session.permissionCodes].sort(),
          ])
        lastUpdateAt = message.at
        if (current && fingerprint(current) === fingerprint(message.session)) {
          if (JSON.stringify(current) !== JSON.stringify(message.session)) {
            transitionEpoch += 1
            localSession = message.session
            localSessionEpoch = transitionEpoch
            queryClient.setQueryData(authSessionQueryKey, message.session)
            sessionStore.getState().markAuthenticated()
          }
          return
        }
        await clearProtectedAuthCache(queryClient)
        if (transitionEpoch !== transitionAtStart) {
          if (sessionAdapter.hasAccessToken() && localSession) {
            queryClient.setQueryData(authSessionQueryKey, localSession)
            sessionStore.getState().markAuthenticated()
          }
          return
        }
        transitionEpoch += 1
        localSession = message.session
        localSessionEpoch = transitionEpoch
        queryClient.setQueryData(authSessionQueryKey, message.session)
        sessionStore.getState().markAuthenticated()
      })
      .catch(() => undefined)
  })

  return {
    async hydrate() {
      try {
        const session = await sessionAdapter.refreshSession()
        rememberSession()
        queryClient.setQueryData(authSessionQueryKey, session)
        sessionStore.getState().markAuthenticated()
        return session
      } catch (error: unknown) {
        if (error instanceof SessionEndedError) {
          return queryClient.getQueryData<SessionResponse>(authSessionQueryKey) ?? localSession
        }
        // A failed refresh is "no session", not an error. Nothing reads the
        // rejection, and an errored bootstrap query is exactly what the
        // browser logs and refetches on remount; the lifecycle store's status
        // is the outcome. The hint is dropped by `clearLocalSession`.
        const transportError = readTransportError(error)
        const failureEpoch = transitionEpoch
        await clearLocalSession()
        if (transitionEpoch !== failureEpoch) {
          return queryClient.getQueryData<SessionResponse>(authSessionQueryKey) ?? localSession
        }
        if (
          transitionEpoch === failureEpoch &&
          transportError?.status === 404 &&
          transportError.code === 'USER_ROLE_SCOPES_NO_ASSIGNMENT'
        ) {
          sessionStore.getState().markNoAssignment()
        }
        return null
      }
    },
    installLogin(response) {
      installLogin(response)
    },
    async submitLogin(request) {
      const attempt = ++loginAttempt
      pendingLoginAttempt = { generation: attempt, startedAt: now() }
      await logoutBarrier()
      if (attempt <= invalidatedLoginAttempt) {
        if (pendingLoginAttempt?.generation === attempt) pendingLoginAttempt = null
        throw new SessionEndedError()
      }
      try {
        const response = await (sessionSync?.runExclusive ?? (async (task) => task()))(() =>
          authService.login(request),
        )
        if (attempt <= invalidatedLoginAttempt) {
          // A logout or a remote END invalidated this attempt while its
          // request was in flight. The response is discarded rather than
          // handed to the caller: resolving would report a successful login
          // (and leak the discarded session's token) for a session that ends
          // unauthenticated. installLoginAttempt's fence below remains the
          // second line of defense for invalidation arriving later still.
          if (pendingLoginAttempt?.generation === attempt) pendingLoginAttempt = null
          throw new SessionEndedError()
        }
        // On success the pending attempt is deliberately left recorded: an
        // END arriving in the response-to-install gap must still be able to
        // invalidate it, and only installLoginAttempt (or a newer attempt,
        // or logout) retires it.
        return { response, attempt }
      } catch (error: unknown) {
        if (pendingLoginAttempt?.generation === attempt) pendingLoginAttempt = null
        throw error
      }
    },
    installLoginAttempt(response, attempt) {
      if (attempt <= invalidatedLoginAttempt || attempt !== loginAttempt) return
      if (pendingLoginAttempt?.generation === attempt) pendingLoginAttempt = null
      installLogin(response)
      installedLoginAttempt = attempt
    },
    logout() {
      if (logoutInFlight) return logoutInFlight
      transitionEpoch += 1
      latestLogoutEpoch = transitionEpoch
      invalidatedLoginAttempt = Math.max(invalidatedLoginAttempt, loginAttempt)
      pendingLoginAttempt = null
      const capturedToken = sessionAdapter.beginLogout()
      localSession = null
      forgetSession()
      sessionStore.getState().clearSession()
      queryClient.removeQueries({ predicate: (query) => isProtectedQuery(query.queryKey) })
      logoutInFlight = (async () => {
        try {
          await (sessionSync?.runExclusive ?? (async (task) => task()))(() =>
            authService.logout(capturedToken),
          )
        } finally {
          sessionSync?.publish({ type: 'session-ended' })
          endedAt = Math.max(endedAt, now())
          transitionEpoch += 1
          try {
            await clearProtectedAuthCache(queryClient)
          } finally {
            localSession = null
            forgetSession()
            sessionAdapter.clearAccessToken()
            sessionStore.getState().clearSession()
            queryClient.removeQueries({ predicate: (query) => isProtectedQuery(query.queryKey) })
          }
        }
      })().finally(() => {
        logoutInFlight = null
      })
      return logoutInFlight
    },
  }

  function installLogin(response: AuthTokenResponse): void {
    if (logoutInFlight) return
    transitionEpoch += 1
    localSession = response.session
    localSessionEpoch = transitionEpoch
    lastLoginAt = now()
    endedAt = 0
    lastUpdateAt = lastLoginAt
    rememberSession()
    sessionStore.getState().installLogin(response)
    queryClient.setQueryData(authSessionQueryKey, response.session)
    sessionSync?.publish({ type: 'session-updated', session: response.session })
  }
}
