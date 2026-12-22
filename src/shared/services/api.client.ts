import axios, {
  AxiosError,
  AxiosHeaders,
  type AxiosInstance,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'

import { environment } from '@/config/env'
import { createDevSession, isDevAuthBypassEnabled } from '@/shared/services/dev-session'
import {
  createSessionAdapter,
  type RefreshSessionRequest,
  type SessionAdapter,
} from '@/shared/services/session-adapter'
import { unwrapData } from '@/shared/api/envelope'
import type { ApiSuccessResponse } from '@/shared/api/api-contracts'
import type { AuthTokenResponse } from '@/shared/auth/session.types'
import { createSessionSync, type SessionSync } from '@/shared/services/session-sync'

/**
 * The two auth paths, declared locally rather than checked against
 * `keyof paths` from the deleted generated artifact.
 *
 * `satisfies keyof paths` guarded these constants against a document that was
 * scheduled for deletion, so its passing said nothing about the live contract;
 * restoring it would drag a deleted dependency back in. The real guard on a path
 * is an integration test that exercises the endpoint.
 */
const AUTH_LOGIN_PATH = '/auth/login'
const AUTH_REFRESH_PATH = '/auth/refresh'

type RetriableRequestConfig = InternalAxiosRequestConfig & {
  _eiamsAuthRetry?: true
  _eiamsAuthorizationContext?: string | null
}

export interface ApiClientBundle {
  client: AxiosInstance
  sessionAdapter: SessionAdapter
  sessionSync: SessionSync
  dispose: () => void
}

export interface CreateApiClientOptions {
  baseURL: string
  /** Optional refresh override — the dev session fixture takes this slot. */
  refreshSession?: RefreshSessionRequest
}

function requestPath(url: string | undefined): string {
  if (!url) {
    return ''
  }

  try {
    return new URL(url, 'http://eiams.invalid').pathname
  } catch {
    return url.split(/[?#]/u, 1)[0] ?? ''
  }
}

function pathEndsWith(url: string | undefined, endpoint: string): boolean {
  return requestPath(url).endsWith(endpoint)
}

function isRefreshExcluded(url: string | undefined): boolean {
  return pathEndsWith(url, AUTH_LOGIN_PATH) || pathEndsWith(url, AUTH_REFRESH_PATH)
}

function headersFor(config: InternalAxiosRequestConfig): AxiosHeaders {
  if (config.headers instanceof AxiosHeaders) {
    return config.headers
  }

  return AxiosHeaders.from(config.headers)
}

function isEligibleUnauthorized(error: AxiosError): error is AxiosError & {
  config: RetriableRequestConfig
} {
  const config = error.config as RetriableRequestConfig | undefined

  return (
    error.response?.status === 401 &&
    config !== undefined &&
    config._eiamsAuthRetry !== true &&
    !isRefreshExcluded(config.url)
  )
}

/**
 * The synthesized body for a non-JSON response.
 *
 * SHAPE CORRECTION. This constant used to be a flat `ProblemDetails` — `code`,
 * `titleAr`, `detailAr`, `traceId` at the top level, which is the shape the
 * provisional OpenAPI snapshot described and NOT the shape the API sends. The
 * frontend's own parser disagrees: `readApiError` (`shared/api/envelope.ts`)
 * only recognises `success: false` with an `error` object, so every one of
 * those fields was read as absent. `normalizeApiError` therefore produced
 * `code: null` and fell back to the generic `status >= 500` string, and
 * `traceId: null` — the correlation id existed on the object and never reached
 * the UI. The same class of bug as the removed `problemFromPayload`.
 *
 * It is now the real nested `ApiErrorResponse`. The code is
 * `GATEWAY_UNEXPECTED_RESPONSE` because `normalizeWireErrorCode` replicates the
 * backend's own upper-snake rule and would reduce the old dotted spelling to
 * exactly that string — which is also how `error-copy-ar.ts` keys its table, so
 * the approved Arabic is selectable. `request_id` carries the trace id, because
 * that is the field `normalizeApiError` surfaces as `traceId`.
 */
const GATEWAY_PROBLEM = {
  success: false as const,
  error: {
    code: 'GATEWAY_UNEXPECTED_RESPONSE',
    message: 'The server returned a response that is not a JSON envelope.',
    details: {},
    request_id: `gateway-${Date.now()}`,
  },
} as const

/**
 * Guards the JSON transport boundary against non-JSON responses.
 *
 * When an origin-relative path has no backend (or a proxy misroutes), the SPA
 * fallback can answer `200 text/html`. Axios then hands the pages an HTML
 * string, which surfaces as cryptic `map is not a function` / `undefined.id`
 * crashes. Rejecting such responses as an explicit 502 lets the standard error
 * normalization produce the Arabic error state with a retry action instead.
 */
function isUnexpectedTextResponse(
  config: InternalAxiosRequestConfig,
  status: number,
  data: unknown,
): boolean {
  if (status === 204) {
    return false
  }

  const responseType = config.responseType ?? 'json'
  return responseType === 'json' && typeof data === 'string' && data.length > 0
}

function nonJsonResponseError(config: InternalAxiosRequestConfig): AxiosError {
  const response: AxiosResponse = {
    config,
    data: GATEWAY_PROBLEM,
    headers: AxiosHeaders.from(config.headers),
    status: 502,
    statusText: 'Bad Gateway',
  }
  return new AxiosError(
    'The server returned a non-JSON response',
    'ERR_BAD_RESPONSE',
    config,
    undefined,
    response,
  )
}

/**
 * The Arabic this failure presents, kept beside the code so the two cannot drift.
 *
 * Previously this string lived only on the flat constant as `detailAr`, where
 * nothing could read it — `normalizeApiError` builds its presentation from
 * `error-copy-ar.ts` by CODE, so a string attached to the synthesized body was
 * unreachable. The code is now keyed in that table and this constant is only
 * the assertion target.
 */
export const GATEWAY_PROBLEM_TITLE_AR = 'استجابة الخدمة غير صالحة.'
export const GATEWAY_PROBLEM_DETAIL_AR =
  'لم تُرجع الخدمة البيانات المتوقعة. تحقق من إعدادات الخادم ثم أعد المحاولة.'

/**
 * Creates one credentialed Axios transport with an attached session boundary.
 * The factory keeps interceptor lifecycle explicit for isolated tests and
 * non-browser consumers; application code uses the singletons below.
 */
export function createApiClient({
  baseURL,
  refreshSession,
}: CreateApiClientOptions): ApiClientBundle {
  const client = axios.create({
    baseURL,
    withCredentials: true,
  })

  const sessionSync = createSessionSync()
  const sessionAdapter = createSessionAdapter(
    refreshSession ??
      (async () => {
        // The backend wraps every response in `ApiResults`, so `response.data`
        // here is the ENVELOPE. This used to be typed `AuthTokenResponse`, which
        // told the compiler nothing was wrong while `installTokenResponse` went on
        // to read `accessToken` and `session` off the envelope — both
        // `undefined`. Session hydration therefore produced no token and no
        // session on the real backend, and `src/modules/auth/services/
        // session-lifecycle.test.ts` only stayed green because its fixture
        // served a bare `AuthTokenResponse`, the one shape this bug accepts.
        //
        // Unwrapped explicitly here rather than through `ApiTransport`: this
        // request sits UNDER the transport, since the transport is what
        // `withCredentials` and the interceptor chain below are for. It is also
        // the reason the envelope guard scopes to service files — the envelope
        // is unwrapped at every layer that has to unwrap it, exactly once each.
        const response = await client.post<ApiSuccessResponse<AuthTokenResponse>>(AUTH_REFRESH_PATH)
        return unwrapData(response.data)
      }),
    sessionSync.runExclusive,
  )

  const requestInterceptor = client.interceptors.request.use((config) => {
    const headers = headersFor(config)

    config.withCredentials = true
    config.headers = headers

    if (!isRefreshExcluded(config.url)) {
      const retryConfig = config as RetriableRequestConfig
      // Replay dispatch (after a refresh) rechecks the captured context
      // against the current one and never overwrites the capture: a request
      // first dispatched under one principal must not ride out under another
      // principal's credential, however the shared refresh cookie changed
      // while it was in flight.
      if (
        retryConfig._eiamsAuthRetry === true &&
        (!retryConfig._eiamsAuthorizationContext ||
          retryConfig._eiamsAuthorizationContext !== sessionAdapter.getAuthorizationContext())
      ) {
        throw new Error('The authorization context changed before request replay')
      }
      if (!headers.has('Authorization')) {
        // Only an automatically attached credential is bound to its context
        // at first dispatch. A caller-supplied Authorization header is left
        // unbound (the capture stays undefined), so its 401 below can never
        // refresh-and-replay under the shared cookie. The logout flow's
        // retained credential is exactly such a caller-supplied header and
        // keeps its single-request behavior.
        if (retryConfig._eiamsAuthorizationContext === undefined) {
          retryConfig._eiamsAuthorizationContext = sessionAdapter.getAuthorizationContext()
        }
        sessionAdapter.applyAuthorizationHeader(headers)
      }
    } else {
      headers.delete('Authorization')
    }

    return config
  })

  const responseInterceptor = client.interceptors.response.use(
    (response) => {
      if (isUnexpectedTextResponse(response.config, response.status, response.data)) {
        return Promise.reject(nonJsonResponseError(response.config))
      }

      return response
    },
    async (error: unknown) => {
      if (!axios.isAxiosError(error) || !isEligibleUnauthorized(error)) {
        throw error
      }

      // `/auth/refresh` is only meaningful when this runtime holds a session
      // credential. An anonymous protected call (e.g. the login page's brand
      // query before it learned better) arrives with no Authorization header
      // and no cookie the browser can describe, so refreshing it can only
      // answer 400 USERS_INVALID_REFRESH_TOKEN and add to the shared per-IP
      // limiter. Let that 401 surface on its own instead. A genuine expired
      // access token is still held here, so that case keeps refreshing.
      if (!sessionAdapter.hasAccessToken()) {
        throw error
      }

      // Only a request whose automatically attached credential was bound to
      // a context at first dispatch may refresh-and-replay. No capture (a
      // caller-supplied Authorization, or an anonymous dispatch) means the
      // shared refresh cookie is never spent on this request's behalf.
      const requestContext = error.config._eiamsAuthorizationContext
      if (!requestContext || requestContext !== sessionAdapter.getAuthorizationContext()) {
        throw error
      }
      error.config._eiamsAuthRetry = true
      await sessionAdapter.refreshSession()
      if (requestContext !== sessionAdapter.getAuthorizationContext()) {
        throw error
      }
      // Axios reuses the rejected request config. Replace its captured bearer
      // with the credential installed by refresh before replaying it. The
      // headers instance is assigned back so the replacement cannot be lost
      // on a detached copy; the request interceptor then rechecks the
      // captured context at dispatch without rebinding it.
      const replayHeaders = headersFor(error.config)
      error.config.headers = replayHeaders
      sessionAdapter.applyAuthorizationHeader(replayHeaders)
      return client.request(error.config)
    },
  )

  return {
    client,
    sessionAdapter,
    sessionSync,
    dispose: () => {
      client.interceptors.request.eject(requestInterceptor)
      client.interceptors.response.eject(responseInterceptor)
      sessionSync.dispose()
    },
  }
}

const useDevSession = isDevAuthBypassEnabled(environment)

if (useDevSession) {
  console.info('[dev] Auth bypass active — /auth/refresh is served by a fixture session')
}

const sharedApiClient = createApiClient(
  useDevSession
    ? { baseURL: environment.apiBaseUrl, refreshSession: async () => createDevSession() }
    : { baseURL: environment.apiBaseUrl },
)

export const apiClient = sharedApiClient.client
export const sessionAdapter = sharedApiClient.sessionAdapter
export const sessionSync = sharedApiClient.sessionSync
