import { http } from 'msw'
import type { HttpHandler } from 'msw'

import { okJson, okPageJson } from './envelope'
import { createOrganization } from './factories'

/**
 * Baseline MSW handler registry.
 *
 * Contract-derived per-endpoint handlers and factories are owned by
 * eiams-frontend-e08-t09. Until they land, feature tests register their own
 * handlers inline via `server.use(...)`.
 *
 * Two baseline handlers cover the organization record used by the app shell
 * and login brand (ADR-0004):
 *
 * - `GET /organizations` serves the REAL paged wire shape for the protected
 *   directory (feature tests that need a different record override inline).
 * - `GET /organization-brand` serves the anonymous minimal `{ name }`
 *   projection that the shared brand hook actually calls, including on the
 *   logged-out login page. Its name is sourced from the same organization
 *   fixture, never from a literal in application code.
 */
export const handlers: readonly HttpHandler[] = [
  http.get('/api/v1/organizations', () => okPageJson([createOrganization()])),
  http.get('/api/v1/organization-brand', () => okJson({ name: createOrganization().name })),
]
