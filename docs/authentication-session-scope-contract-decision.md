# EIAMS Authentication, Session, and Active-Scope Contract Decision

**Status:** Approved frontend and provisional API contract decision  
**Decision ID:** D-AUTH-01  
**Version:** 1.2.0 (wording reworded 2026-11-30; documentation-only, no new decision)  
**Beads:** `eiams-frontend-e01-t03`, `eiams-frontend-7ipk.1` (cardinality amendment)  
**Decision date:** 2026-08-09  
**Amended:** 2026-08-11 (`eiams-frontend-e01.8`); 2026-09-01 (`eiams-frontend-7ipk.1`, D-SRS-01)  
**Reworded:** 2026-11-30 (owner-directed alignment of the wording to the implemented contract; see below)
**Password bounds aligned:** 2026-11-30 (`EIAMS-CONFLICT2-PASSWORD-BOUNDS-007`; code + documentation, no new RESOLUTION) — item #2 resolved to 8–128.
**Suspended-account documented:** 2026-11-30 (`EIAMS-CONFLICT3-SUSPENDED-DOCS-008`; documentation-only, no new RESOLUTION) — item #3 resolved to the implemented `403 USERS_SUSPENDED` behavior.
**Invalid-login documented:** 2026-11-30 (`EIAMS-CONFLICT1-INVALID-LOGIN-DOCS-010`; documentation-only, no new RESOLUTION) — item #1 resolved to the implemented `404 USERS_NOT_FOUND` behavior, with an explicit security note (see the follow-through below).
**Refresh/session-expiry documented:** 2026-11-30 (`EIAMS-CONFLICT4-REFRESH-DOCS-009`; documentation-only, no new RESOLUTION) — item #4 resolved to the implemented `400 USERS_INVALID_REFRESH_TOKEN` / `403 REFRESH_TOKEN_ORIGIN_REJECTED` / `429 RATE_LIMIT_EXCEEDED` behavior and the single-flight 401-refresh interceptor.

## Reword record (2026-11-30) — D-AUTH-01 wording aligned to the implemented contract

Per the system owner's direct instruction (task `EIAMS-CONFLICT9-DAUTH01-REWORD-002`),
D-AUTH-01's own text below was **reworded in place** so that it describes the auth/session
contract as actually implemented, rather than the earlier provisional wording. This is a
**documentation reword only** — not a new RESOLUTION, not a code change, and not a runtime
claim. The D-09 deferral (2026-11-15), which previously left this wording untouched, is
**preserved** in `docs/route-permission-scope-matrix.md` (the deliberate-unchanged note) and
in `docs/DECISIONS.md`; the owner has now exercised that deferred alignment directly rather
than minting a new decision.

Divergences reworded here (also carried as numbered items in the `SYSTEM_ADMIN/login.html`
diagram; that diagram's items #9, #5, #6, #8 and #2 are marked RESOLVED — item #5 by the
documentation-only task `EIAMS-CONFLICT5-SESSION-SHAPE-003`, item #6 by the
documentation-only task `EIAMS-CONFLICT6-NO-ASSIGNMENT-004`, and item #8 by the
documentation-only task `EIAMS-CONFLICT8-LOGOUT-005`, all on 2026-11-30, and item #2 by the
code-and-documentation task `EIAMS-CONFLICT2-PASSWORD-BOUNDS-007` on 2026-11-30, which
unified the password rule at 8–128 across the frontend schema and the backend validator —
while items #3 and #7 remain their own separately owned tasks; item #1 is resolved by
the documentation-only task `EIAMS-CONFLICT1-INVALID-LOGIN-DOCS-010` (2026-11-30 —
see the follow-through below), and item #4 is resolved by the documentation-only
task `EIAMS-CONFLICT4-REFRESH-DOCS-009` (2026-11-30 — see the follow-through
below)):

- invalid-login status and code (#1): `404 USERS_NOT_FOUND`, not `401 auth.invalid_credentials`;
- refresh / session-expiry status and codes (#4): `400 USERS_INVALID_REFRESH_TOKEN`,
  `403 REFRESH_TOKEN_ORIGIN_REJECTED`, and `429 RATE_LIMIT_EXCEEDED`, not `401 auth.session_expired`;
- session shape and the absence of scope switching (#5): `user · role · activeScope` (required)
  `· permissionCodes`, with no `scopeState`, `availableScopes`, `activeRoles`, or `PUT /auth/active-scope`;
- no-assignment behavior (#6): `404 UserRoleScopes.NoAssignment`, with no `Unavailable` state on the wire
  (the Arabic «لا يتوفر نطاق عمل» screen is a defensive UI state only);
- logout response (#8): `200` with an empty success envelope, not `204`.

The suspended-account disclosure divergence (#3) and the login-page organization-mark
divergence (#7) are **not** resolved here: their original wording is retained and each
remains a separately owned item. The password-bound divergence (#2) is resolved by
`EIAMS-CONFLICT2-PASSWORD-BOUNDS-007` (2026-11-30, owner-directed, no new RESOLUTION):
the original wording is retained as a historical record, but the unified 8–128 rule now
applies to both the frontend schema and the backend validator. The Arabic-copy inversion is
likewise preserved, not undone (see §“Decision” and §“Session projection” below, and
`docs/backend-contract-reconciliation.md` §5).

**Item #6 follow-through (2026-11-30, `EIAMS-CONFLICT6-NO-ASSIGNMENT-004`):** the
no-assignment wording above already describes the implemented contract; this task
additionally aligns the canonical system-repository texts
(`docs/single-role-single-scope-assignment-decision.md`,
`docs/route-permission-scope-matrix.md`) and marks diagram card #6 RESOLVED. It
remains documentation-only — no code change, no new RESOLUTION, no runtime claim —
and leaves D-SRS-01's single persistent assignment rule untouched.

**Item #8 follow-through (2026-11-30, `EIAMS-CONFLICT8-LOGOUT-005`):** the logout
wording above already describes the implemented contract; this task re-derived it
from code, aligns the canonical system-repository route matrix, and marks diagram
card #8 RESOLVED. Verified in `LogoutController.cs`: `[AllowAnonymous]`,
`[EnableRateLimiting(RateLimitingPolicies.Authentication)]`, a `200 OK`
`ApiResponse<EmptyResponse>` response type, refresh-token resolution through
`RefreshTokenTransport.Resolve` (which can reject with `400 REFRESH_TOKEN_BODY_DISABLED`
or `403 REFRESH_TOKEN_ORIGIN_REJECTED`), a possibly-null token passed to the handler,
and `AuthCookies.ClearRefreshTokenCookies` on the accepted path. Verified in
`LogoutUserCommandHandler.cs`: `Result.Success()` is returned without touching the
store when the token is blank, unknown, or has no `SessionId`; otherwise every
active (`RevokedOnUtc == null`) refresh token for that user and `SessionId` is revoked
and, when any were revoked, a synthetic `Logout` audit subject with operation
`LogoutUserCommand` is recorded. The frontend's `auth.service.ts` calls
`transport.requestEmpty`, which reads nothing from the body, so the empty envelope
is consumed without change. This remains documentation-only — no code change, no new
RESOLUTION, no runtime claim (the endpoint was not exercised against a running stack
by this task).

**Item #7 follow-through (2026-11-30, `EIAMS-CONFLICT7-ORG-BRAND-006`):** the
login-page organization mark is now served from the organization record on the
anonymous surface. Re-derived from code: `use-active-organization.ts` was gated on
`status === 'authenticated'` and called `GET /organizations`, which requires
`organization.view` and answers `401 AUTHENTICATION_REQUIRED`; an anonymous fetch
therefore could not supply the brand and would have entered the `/auth/refresh`
chain. The implemented fix is a dedicated anonymous-safe read,
`GET /api/v1/organization-brand`, whose only projected field is the organization
`name` (no id, code, status, scope or user data), plus an un-gated
`useActiveOrganization` / `getOrganizationBrand` client path. The protected
`GET /organizations` directory contract is unchanged; no permission check was
weakened and no `/auth/refresh` call was added to `/login`. The canonical name
`الهيئة المركزية للرقابة والتفتيش` is RESOLUTION-076 / ADR-0004 and is read from
the seeded record — it is never a hardcoded literal or a fallback in application
code. Unlike cards #5/#6/#8/#9, this card required a CODE change; there is still
**no new RESOLUTION** and no redefinition of D-AUTH-01's auth/session contract.
Focused tests cover the anonymous brand fetch, the logged-out login page (one
public call, zero `/organizations`, zero `/auth/refresh`), and the shell footer.
The canonical route matrix carries the new route; the SYSTEM_ADMIN login diagram
card #7 is marked RESOLVED. Runtime verification is reported in the task handoff,
not asserted by this record.

**Item #4 follow-through (2026-11-30, `EIAMS-CONFLICT4-REFRESH-DOCS-009`):** the
refresh/session-expiry wording above already describes the implemented contract;
this task re-derived it from code and marks diagram card #4 RESOLVED. Verified in
`RefreshTokenController.cs`: `[AllowAnonymous]`, a bodyless `POST /auth/refresh`
that resolves the credential through `RefreshTokenTransport.Resolve` (which rejects
a request carrying a body with `400 REFRESH_TOKEN_BODY_DISABLED` and a disallowed
origin with `403 REFRESH_TOKEN_ORIGIN_REJECTED`), answers a missing or blank
cookie with `400 USERS_INVALID_REFRESH_TOKEN` (`UserErrors.InvalidRefreshToken`,
an `Error.Problem`), clears the refresh cookies on any handler failure before
returning the problem, and applies
`[EnableRateLimiting(RateLimitingPolicies.Authentication)]`, whose rejection path
(`RateLimitingExtensions.cs`, `RejectionStatusCode = 429`) is serialized as
`429 RATE_LIMIT_EXCEEDED` (`ApiResults.cs`). Verified in
`RefreshTokenCommandHandler.cs`: an unknown token hash, a replayed (revoked)
token — which also revokes the user's whole active token family — and an expired
token — revoked on sight — all fail with `UserErrors.InvalidRefreshToken`; a
suspended user fails with `Users.Suspended` (item #3, separate). Verified in
`api.client.ts`: the response interceptor refreshes at most once per ordinary
`401` (the `_eiamsAuthRetry` guard), never for the login or refresh paths
(`isRefreshExcluded`), and never when this runtime holds no access token; a
successful refresh retries the original request exactly once. Verified in
`session-adapter.ts`: concurrent failures share one in-flight refresh, and a
failed refresh clears the in-memory access token and publishes `session-expired`.
Verified in `session-lifecycle.ts`: `session-expired` drives `clearLocalSession()`
— protected query caches are cancelled and removed, the `eiams.auth.has-session`
hint is dropped, and the lifecycle store returns to anonymous, which routes the
user to the Arabic login page; the explicit `logout()` path is locally final even
if the network response is lost. Verified in `error-copy-ar.ts`:
`USERS_INVALID_REFRESH_TOKEN` («انتهت الجلسة. يرجى تسجيل الدخول مجدداً.»),
`REFRESH_TOKEN_ORIGIN_REJECTED`, and `RATE_LIMIT_EXCEEDED` all carry approved
Arabic copy. No `401 auth.session_expired` is emitted anywhere. This remains
documentation-only — no code change, no new RESOLUTION, no runtime claim (the
endpoint was not exercised against a running stack by this task).

**Item #1 follow-through (2026-11-30, `EIAMS-CONFLICT1-INVALID-LOGIN-DOCS-010`):**
the invalid-login wording above already describes the implemented contract; this
task re-derived it from code, records the security analysis, and marks diagram
card #1 RESOLVED. Verified in `LoginUserCommandHandler.cs`: the credential
lookup selects only `Id` and `PasswordHash` by normalized username (email is
deliberately never consulted); an unknown username still runs
`passwordHasher.Verify` against a syntactically valid dummy PBKDF2-SHA512 hash
(`DummyPasswordHash`) so the verification work is equalized; and BOTH the
unknown-username path (`credentials is null`) and the wrong-password path
(`!verified`) return the SAME error, `UserErrors.NotFoundByUsername` — which is
also the answer for a throttled username+IP pair whose failure counter is
blocked, while the failure-counter state is committed inside the transaction.
Verified in `UserErrors.cs:11-13`: `NotFoundByUsername` is
`Error.NotFound("Users.NotFound", …)`, which `CustomResults.cs:31` maps to
`ErrorType.NotFound → 404` and the envelope normalizes to the wire code
`USERS_NOT_FOUND`. Verified in `LoginController.cs`: a failure returns
`CustomResults.Problem` — no access token, no session, and no refresh cookie is
set (the cookie is written only on the success path). Verified in the frontend:
`error-copy-ar.ts:85-90` maps `USERS_NOT_FOUND` to «لم يتم العثور على البيانات
المطلوبة.» with an explicit comment that the copy is deliberately identical to a
generic miss so the API's distinct 404 cannot become confirmation that a
username exists, and `api-error.ts`'s `STATUS_FEEDBACK[404]` fallback renders
the identical string, while the dot-case `AUTH_FEEDBACK['auth.invalid_credentials']`
entry is unreachable by construction (its keys never match the normalized code).
**Security note:** the two failure classes are indistinguishable to the client —
identical status, identical wire code, identical English message, and a body
byte-identical apart from `request_id`, with equalized verification time — so
the UI carries no username-enumeration signal. The only distinct feature is the
404 status itself versus the conventional 401: monitoring that keys
authentication-failure alerting on 401 will not see these attempts, so
`404 USERS_NOT_FOUND` on `POST /auth/login` must be treated as the
authentication-failure signal in operational logging and alerting, not as a
resource lookup error. This remains documentation-only — no code change, no new
RESOLUTION, no runtime claim (the endpoint was not exercised against a running
stack by this task).

## Amendment 1.1.0 — D-SRS-01 supersedes multi-scope cardinality (2026-09-01)

**Read this section before any part of this document that describes more than one
assignable scope.** The single-role / single-scope decision
`docs/single-role-single-scope-assignment-decision.md` (D-SRS-01, ratified
`eiams-frontend-7ipk.1`) narrows the assignment model, and the parts of this
document listed below are **superseded**.

D-SRS-01 governs where they conflict: one EIAMS user has exactly one persistent
role at exactly one scope.

### Superseded by D-SRS-01

| Location in this document | Superseded text | Governing replacement |
| --- | --- | --- |
| "Session projection" | `availableScopes` collection | Not part of the v1 session. |
| "Session projection" and "Scope resolution" | `scopeState` includes `SelectionRequired` | `Selected` while the sole assignment is valid; `Unavailable` only when the server detects it invalid. |
| "Token and session lifecycle" | `PUT /auth/active-scope` row | No user-selectable scope in v1; the sole assignment determines `activeScope`. |
| "Scope resolution and switching" items 3 and 6-7 | "With more than one, no scope is selected until the user chooses one"; the whole scope-switching and switch-failure sequence | The server selects the user's sole assignment. The browser never chooses among scopes. |
| "Frontend state boundaries" and "Until hydration finishes" | the `SelectionRequired` scope-selection gate | `Unavailable` renders the Arabic contact-administrator state only. |

### Explicitly unchanged

Token transport, the rotating `HttpOnly` refresh cookie, the single-flight
refresh adapter, `401`/`403` semantics, the rule that the server authorizes every
request, the permission vocabulary, and hierarchy-derived effective permissions
all remain exactly as written below. D-SRS-01 changes **assignment cardinality
and client scope choice only**. A Site-assigned role still confers its effective
permissions over that site's warehouses; the user still holds one assignment.

`Unavailable` is retained solely as a defensive server state for an assignment
that is inactive or invalid. It is never a durable zero-assignment account and
never permission to create one.

**Reword note (2026-11-30):** the implemented backend emits no `Unavailable` state on the
wire and exposes no `PUT /auth/active-scope` route; a caller with no valid assignment
receives `404 UserRoleScopes.NoAssignment`. The prose in this amendment records the
D-SRS-01 supersession history; the reword record above and the rewritten sections below
state the implemented contract.

### Contract consequence

The generated surface is not yet conformant: the provisional OpenAPI still
publishes `availableScopes`, `ScopeState = "Selected" | "SelectionRequired" |
"Unavailable"`, `PUT /auth/active-scope`, and an array-shaped
`ReplaceRoleScopesRequest`. **Do not adapt to it in the browser.** Regeneration
is owned by `eiams-frontend-whhu.11` and ratified by `eiams-frontend-e01.7`, per
D-SRS-01: "No handwritten frontend adapter may conceal a different backend
behavior." Frontend work that depends on the conformant surface is tracked by
`eiams-frontend-7ipk.4` and is blocked until those land.

## Decision

EIAMS v1 uses a server-authoritative session with short-lived JWT access tokens
and rotating refresh tokens. The browser sends the access token as an HTTP
Bearer credential, but never persists either token in Zustand, TanStack Query,
Web Storage, IndexedDB, route state, or a URL. The refresh token is delivered
only as a host-only `Secure`, `HttpOnly`, `SameSite=Strict` cookie scoped to
`/api/v1/auth`; JavaScript cannot read or submit its value directly.

The authenticated session response is the sole frontend source for the current
user, their single role, the server-assigned active scope, and the effective
permission codes. Authorization remains server-enforced on every request. The
frontend uses the same response only to hide inaccessible routes/actions and to
avoid presenting operations that the server will reject. There is no client-side
scope selection or switching in v1.

An active scope is a server session choice, not a client-authored header or
filter. `Enterprise`, `Site`, and `Warehouse` are the only v1 scope types.
`scopeId` is `null` for Enterprise and a UUID for Site or Warehouse, matching
PRD Schema v5.

**Preserved inversion note (server Arabic).** This decision was written on the
assumption that the server supplies Arabic (`ProblemDetails.titleAr` / `detailAr`).
The implemented API returns an English `message` plus a machine code (for example
`USERS_NOT_FOUND`, `USERS_INVALID_REFRESH_TOKEN`) instead. Arabic feedback is
therefore frontend-owned, keyed on the normalized wire code; this inversion of the
original assumption is recorded in `docs/backend-contract-reconciliation.md` §5 and
implemented in `src/shared/api/error-copy-ar.ts`. The reword preserves this note and
does not re-assert the inverted assumption.

## Problem being solved

The governing sources establish JWT access/refresh authentication, scoped RBAC,
and a protected shell, but they do not define token transport, session
hydration, active-scope selection, or effective-permission calculation. The
provisional OpenAPI also exposed refresh tokens to JavaScript and required an
Enterprise UUID, contradicting the SAD and PRD respectively. Leaving those
choices to individual pages would create token leakage, inconsistent scope
checks, cross-scope cache exposure, and incompatible API adapters.

## Governing evidence

| Source | Governing consequence |
| --- | --- |
| PRD Chapters 5 and 10 | RBAC is Role-to-Permission through `RolePermission`; `UserRoleScope` grants roles at Enterprise, Site, or Warehouse scope; Enterprise `scope_id` is nullable. User and Employee are separate identities. |
| PRD Chapter 12 prerequisite 1 | Every operation requires the relevant permission within the target warehouse scope. |
| SAD sections 7–9 and 12 | Protected routes check authentication; scope-aware server responses are authoritative; Axios owns one JWT/refresh boundary; sensitive tokens stay out of UI state and route parameters; `401` returns through the auth flow. |
| BDM D-BDM-01 | A user may have multiple scoped role assignments; permission/scope enforcement is server-authoritative. |
| D-OAS-01/D-OAS-02 | The contract must expose bootstrap, refresh/logout, effective scope and permission visibility without page-specific tokens or ad-hoc headers. |
| UI design section 4 | The application shell displays user identity, role context, logout, and the current site/warehouse scope. |
| AGENTS.md | Server data belongs to TanStack Query, Zustand is UI-only, and every route/menu/action is permission-gated. |
| OWASP HTML5 and Session Management guidance | Session identifiers must not be placed in Web Storage; Secure, HttpOnly, and SameSite cookie controls reduce browser token exposure. |
| RFC 9700 section 4.14 | Browser/public-client refresh tokens require replay protection through sender constraint or refresh-token rotation. EIAMS v1 selects rotation. |

External security references refine transport safety; they do not override EIAMS
business semantics.

Security references:

- [OWASP HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html)
- [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- [RFC 9700 — Best Current Practice for OAuth 2.0 Security](https://www.rfc-editor.org/rfc/rfc9700.html)

## Identity and authentication rules

1. `User` is the login identity. An optional Employee link supplies display
   context but never substitutes as an authentication subject.
2. The login request contains only `username` and `password`. As implemented, an
   unknown username and a wrong password both resolve to the same `404 USERS_NOT_FOUND`
   result (`LoginUserCommandHandler` collapses both onto `NotFoundByUsername`), and the
   frontend renders one neutral Arabic message via `error-copy-ar.ts`. The earlier
   `401 auth.invalid_credentials` claim is withdrawn by this reword (diagram item #1,
   marked RESOLVED by `EIAMS-CONFLICT1-INVALID-LOGIN-DOCS-010`, 2026-11-30 — see the
   follow-through and security note in the reword record above).
   The requirement never to reveal whether the account is absent, inactive, suspended,
   or disabled is retained; the implemented `403 USERS_SUSPENDED` divergence is tracked
   separately (item #3) and is not reworded here.
3. The login password is a required credential with a minimum length of eight
   characters and a maximum length of 128 characters. This is an input-shape
   invariant only: the frontend does not impose character-class, composition,
   reuse, or account-policy rules beyond the contract.
   **Resolved (item #2):** the frontend Zod schema (`auth.schemas.ts`) and the backend
   FluentValidation validator (`LoginUserCommandValidator.cs`) now both enforce 8–128,
   per the owner-directed task `EIAMS-CONFLICT2-PASSWORD-BOUNDS-007` (2026-11-30, no
   new RESOLUTION). The earlier prose described the frontend's 8–200 rule against a
   backend that validated only non-empty with a maximum of 128 and no minimum of 8.
4. Account eligibility, password verification, throttling, and lockout are
   backend security responsibilities. The frontend does not infer them from
   locally cached user administration data.
5. Successful login returns `200` with an `AuthTokenResponse` envelope —
   `accessToken`, `expiresInSeconds`, and a `session` of shape
   `user · role · activeScope · permissionCodes` — and sets the rotating refresh
   cookie. The response body never contains a refresh token.
6. Access and refresh lifetimes are deployment/security configuration. The
   response exposes `expiresInSeconds`; the frontend contains no hard-coded
   token duration.

## Token and session lifecycle

| Operation | Authentication | Contract behavior (implemented) |
| --- | --- | --- |
| `POST /auth/login` | Anonymous credentials | Returns `200` with an access-token envelope + session and sets the rotating refresh cookie. Malformed input → `400`; disallowed origin → `403 REFRESH_TOKEN_ORIGIN_REJECTED`; rate limited → `429 RATE_LIMIT_EXCEEDED`. |
| `POST /auth/refresh` | Refresh cookie | Bodyless and cookie-authenticated; rotates the token and returns a new access token + current session. Missing/blank/invalid/expired/replayed cookie → `400 USERS_INVALID_REFRESH_TOKEN`; disallowed origin → `403 REFRESH_TOKEN_ORIGIN_REJECTED`; rate limited → `429 RATE_LIMIT_EXCEEDED`. No `401 auth.session_expired` is emitted. |
| `GET /auth/session` | Bearer access token | Returns the authoritative current session without minting tokens. |
| `PUT /auth/active-scope` | — | **No such route in v1.** There is no user-selectable scope and no scope switching; the server assigns the sole active scope at login/refresh/session. |
| `POST /auth/logout` | Optional refresh cookie/access context | Idempotently revokes the token family and clears the refresh cookie; returns `200` with an empty success envelope (`ApiResponse<EmptyResponse>`), **not `204`**, even when the caller has no valid cookie. |

The refresh cookie is host-only; no `Domain` attribute is set. Production must
use HTTPS. The API validates allowed origins for cookie-mutating authentication
requests. Development uses the configured HTTPS proxy/origin and must not add a
Web Storage fallback.

The Axios session adapter performs at most one refresh attempt for an ordinary
API `401`. Concurrent failures share one in-flight refresh. It never refreshes
in response to a login or refresh failure and never loops. A failed refresh
clears the in-memory access token and authenticated caches, then returns the user
to the Arabic login route. `403` preserves the session and renders an
authorization failure; it is not treated as token expiry.

## Session projection

The implemented session projection — the backend's
`Application.Users.GetSession.UserSessionResponse` and the canonical frontend
`SessionResponse` in `src/shared/auth/session.types.ts` — contains exactly:

- `user`: stable user identity and display data (`id`, `email`, `firstName`,
  `lastName`, `employeeId`, `employeeName`);
- `role`: the user's single role (`id`, `name`, `nameAr`, `description`) — singular, per D-SRS-01;
- `activeScope`: the server-assigned scope (`scopeType`, `scopeId`, `scopeName`), **required**;
- `permissionCodes`: the effective backend permission codes for that active scope.

No `availableScopes`, `scopeState`, or `activeRoles` member exists on the wire or in the
canonical frontend type. The earlier `availableScopes` / optional-`activeScope` wording is
withdrawn by this reword (diagram item #5); the defensive Arabic «لا يتوفر نطاق عمل» screen
is a UI state only and has no `Unavailable` wire value (item #6). The Arabic label for the
role comes from the server's `nameAr`, while Arabic error copy is frontend-owned — see the
preserved inversion note in §“Decision” and `docs/backend-contract-reconciliation.md` §5.

`activeRoles` was deliberately removed (see Amendment 1.1.1); the backend never emitted it.

The frontend does not decode JWT claims to build this projection and does not
merge role assignments itself. Token claims are authentication inputs, not a UI
authorization model.

## Scope resolution (single assignment; no switching)

1. Only currently effective `UserRoleScope` assignments participate. Expired,
   future, inactive-role, or otherwise invalid assignments are excluded by the
   server.
2. Enterprise scope has `scopeId = null`; Site and Warehouse scopes use the
   corresponding UUID. The session's `activeScope` projection carries only
   `scopeType`, `scopeId`, and `scopeName` — there is no `siteId` member on the wire.
3. Under D-SRS-01 a user has exactly one persistent role at exactly one scope, and
   the server selects that sole assignment on login/refresh. There is no user choice
   and no `SelectionRequired` state. If the account has no active assignment, the
   server returns `404 UserRoleScopes.NoAssignment` — **no `Unavailable` session is
   emitted**. The frontend's «لا يتوفر نطاق عمل» screen remains a defensive UI state
   for that error, not a wire state (diagram item #6).
4. Effective `permissionCodes` are the grants of the user's assignment at its scope
   (Enterprise grants apply at Enterprise; a Site assignment carries its Site grants,
   a Warehouse assignment its Warehouse grants, with applicable Enterprise grants).
   V1 has grants only; no client-side deny model is introduced.
5. The API re-authorizes every protected operation against that single assignment.
   The frontend never supplies a client-authored scope header or filter, so the
   session's authority cannot be expanded by the client.

**No scope switching in v1.** There is no `PUT /auth/active-scope` route and no
switch-failure sequence; the frontend installs the session returned by login/refresh/
session and has no scope switch on which to cancel requests or invalidate scoped query
caches. The former switching and `auth.scope_not_available` clauses are withdrawn by this
reword (diagram item #5).

The exact route-to-permission vocabulary remains D-RBAC work in
`eiams-frontend-e01-t07`; this decision defines how effective codes arrive and
how they are scoped.

## Frontend state boundaries

| State | Owner | Persistence rule |
| --- | --- | --- |
| Access token | Shared auth/session adapter memory | Never persisted and never exposed through component props beyond the HTTP boundary. |
| Refresh token | Browser-managed HttpOnly cookie | Never readable by JavaScript. |
| Session projection | TanStack Query | Single authoritative query; invalidate/refetch after login/refresh (role or assignment changes); no scope switch exists. |
| Auth lifecycle (`unknown`, `anonymous`, `authenticated`) | Minimal auth integration state | May be represented in the auth store; it must not duplicate user, roles, permissions, or scopes. |
| Active scope | Session projection | Never maintained as an independent persisted Zustand value. |
| Login form | React Hook Form + Zod | Password is cleared after completion/failure and never logged. |

Until hydration finishes, protected routes render a neutral loading boundary.
Anonymous routes do not flash the application shell. There is no `SelectionRequired`
scope-selection gate in v1; the defensive Arabic «لا يتوفر نطاق عمل» state exists only
as a UI fallback for the `404 UserRoleScopes.NoAssignment` error, not as a wire
`Unavailable` value. Return paths are internal route identifiers only and must be
validated to prevent open redirects.

## Error and revocation behavior

| Condition | HTTP/result (implemented) | Frontend behavior |
| --- | --- | --- |
| Invalid login or non-authenticatable account | `404 USERS_NOT_FOUND` (unknown username and wrong password are byte-identical apart from `request_id`), with neutral Arabic copy from `error-copy-ar.ts` | Keep login visible; do not disclose account state. The former `401 auth.invalid_credentials` claim is withdrawn (item #1, RESOLVED 2026-11-30 by `EIAMS-CONFLICT1-INVALID-LOGIN-DOCS-010`; the 404 itself is the authentication-failure signal — see the security note in the reword record). |
| Missing/expired access token | `401 AUTHENTICATION_REQUIRED` | Shared adapter attempts one refresh where eligible (login/refresh paths excluded); the old `auth.access_expired` / `auth.unauthorized` labels are not emitted. |
| Missing/blank/invalid/expired/replayed refresh token | `400 USERS_INVALID_REFRESH_TOKEN` | Clear authenticated state and protected query data; route to login. No `401 auth.session_expired` is emitted (item #4). |
| Cookie-auth request from a disallowed origin | `403 REFRESH_TOKEN_ORIGIN_REJECTED` | Preserve no credential data, show safe Arabic failure, do not retry. The former `auth.origin_denied` label is not emitted (item #4). |
| Rate limit on an authentication endpoint | `429 RATE_LIMIT_EXCEEDED` | Show Arabic throttle copy; do not loop. |
| Authenticated but permission missing | `403 AUTHORIZATION_FORBIDDEN` | Preserve session; show permission-safe feedback. The former `auth.permission_denied` label is not emitted. |
| Authenticated user has no active assignment | `404 USER_ROLE_SCOPES_NO_ASSIGNMENT` (domain code `UserRoleScopes.NoAssignment`) | No `200` session with `scopeState=Unavailable` is emitted; block feature routes and show the defensive Arabic «لا يتوفر نطاق عمل» contact-administrator state (item #6). |
| Logout | Idempotent `200` with an empty success envelope, clearing the cookie | Clear token/caches locally even if the network response is lost; the former `204` claim is withdrawn (item #8). |

Raw tokens, passwords, cookie values, and authorization headers must never be
logged, placed in audit field diffs, included in error detail, or copied into
telemetry. Tabs must receive logout/scope invalidation signals without copying
token values through browser storage; the concrete synchronization mechanism is
owned by the session implementation task.

## Compatibility and OpenAPI impact

D-AUTH-01 required a provisional contract version increment and these changes; the
parenthetical records what the implemented contract actually does after this reword:

- remove `RefreshTokenRequest` and the response-body `refreshToken` field (done — refresh
  is bodyless and cookie-authenticated);
- add a cookie security scheme and refresh-cookie response header (done);
- make logout idempotent and capable of clearing the cookie without a valid access token
  (done — returns `200` with an empty envelope, not `204`);
- **withdrawn:** add `ScopeState` and `NullableUuid` schemas — the implemented session has
  no `scopeState`; `scopeId` is simply nullable for Enterprise;
- expose `permissionCodes` (done) with a **required** `activeScope` — the old "omit
  `activeScope` unless one is selected" clause is withdrawn (item #5);
- permit `scopeId = null` only for Enterprise in the session projection (no switch payload
  exists, so the switch-payload half is withdrawn — item #5);
- distinguish user account status from generic reference-data status (the implemented
  suspended-account behavior is a separate open item, #3); and
- document the implemented UPPER_SNAKE_CASE wire codes (`USERS_NOT_FOUND`,
  `USERS_INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_ORIGIN_REJECTED`,
  `USER_ROLE_SCOPES_NO_ASSIGNMENT`, `AUTHENTICATION_REQUIRED`, …) in
  `docs/backend-contract-reconciliation.md` and `src/shared/api/error-copy-ar.ts`,
  not the former dotted `auth.*` labels.

Backend ratification remains `eiams-frontend-e01.7`. The canonical frontend session types
are now handwritten (`src/shared/auth/session.types.ts`) under D-INT-02; a future
regeneration must not reintroduce `ScopeState`, `availableScopes`, or an optional
`activeScope`.

### Amendment 1.0.1 — login password input validation

The previously deferred login-password input rule is resolved: `LoginRequest.password`
requires 8–128 characters, enforced identically by the frontend Zod schema and the
backend FluentValidation validator (`EIAMS-CONFLICT2-PASSWORD-BOUNDS-007`, 2026-11-30,
owner-directed, no new RESOLUTION). The earlier 8–200 figure described the frontend
only; the versioned OpenAPI request schemas carry no explicit length bounds, so this
amendment records the enforced rule without a snapshot version or checksum change.
Future backend/API changes to either bound must follow the normal versioned
OpenAPI and provenance process before the frontend schema changes.

## Affected Beads

| Bead | Required outcome |
| --- | --- |
| `e08-t03` | One Axios/session adapter owns bearer injection, credentialed auth calls, single-flight refresh, and retry termination. |
| `e06-t01` | Generate and wrap only the D-AUTH-01 login/session/scope schemas and operations. |
| `e06-t02` | Store lifecycle state and in-memory access-token access only; do not duplicate the session projection. |
| `e06-t03` | Provide the Arabic accessible login form and generic credential failure. |
| `e06-t04` | Hydrate through refresh, implement revocation/logout, and clear protected caches. |
| `e06-t05` | Distinguish unknown, anonymous, and authenticated route states (no `authenticated-without-scope` wire state exists). |
| `e06-t07`, `e07-t05` | Consume the required server-provided `activeScope` and `permissionCodes` (no scope switch exists to isolate caches across). |
| `e01-t07`, `e06-t06` | Define and consume exact permission codes without changing D-AUTH-01 scope resolution. |
| `e22-t06` | Manage role-scope assignments; session responses remain the runtime effective projection. |
| `e24-t06`, `e26-t02` | Verify hierarchical scope, revocation, token non-persistence, refresh replay handling, and cross-scope data isolation. |

## Rejected alternatives

| Alternative | Reason rejected |
| --- | --- |
| Store access/refresh JWTs in `localStorage`, `sessionStorage`, IndexedDB, or Zustand persistence | Exposes durable bearer credentials to JavaScript/XSS and contradicts the SAD token-state boundary. |
| Return the refresh token in JSON and accept it in a request body | Forces JavaScript ownership of the long-lived credential and duplicates cookie/session concerns in the frontend. |
| Put scope IDs or permission arrays in client-controlled headers | Creates an ad-hoc authorization protocol and lets presentation state masquerade as authority. |
| Derive permissions by downloading all role assignments | Duplicates the server authorization engine and risks stale or over-broad grants. |
| Automatically prefer Enterprise or the broadest available scope | Violates least surprise and can expose data beyond the user's intended working context. |
| Treat every `401`/`403` as logout | Causes refresh loops and destroys valid sessions on ordinary authorization failures. |
| Keep protected query caches after a scope switch | Risks displaying data fetched under a different site or warehouse context. |

## Explicitly deferred backend/security parameters

Password complexity, failed-login throttling/lockout thresholds, access and
refresh lifetimes, idle/absolute session timeouts, signing-key rotation, and any
future MFA/SSO policy are not specified by the PRD. They are backend/security
deployment decisions, not frontend constants. `eiams-frontend-e01.7` must
ratify their contract effects, and the release security review must verify them
before production. Their absence does not block mock/type generation because
the frontend consumes server expiry metadata and generic problem codes.

### Amendment 1.1.1 — `activeRoles` removed from the session projection

D-AUTH-01 added `activeRoles: EffectiveRole[]` to the session. It is now
removed, from the contract decision, the generated client, the frontend, and
every fixture. `EffectiveRole` goes with it.

Why: the backend does not emit it, and nothing needs it. D-SRS-01 already
settled the shape of this projection around exactly one role-scope pair per
user, with permissions carried by `permissionCodes` — so the field was both
absent and redundant. Keeping it in the contract had produced three concrete
defects rather than zero:

- `src/modules/auth/components/session-user-menu.tsx` read
  `session.activeRoles.map(...)` unguarded, so on the real backend that was a
  `TypeError` on every authenticated render of the shell user menu.
- `src/test/msw/factories.ts` had to invent a role to satisfy the generated
  type, so the suite asserted a projection the API never sends and masked the
  crash above.
- The deleted generated artifact declared the field REQUIRED, with no
  `?`, which is how a stale generated type became the reason the UI assumed a
  field existed.

Consequences, all intentional:

- The shell user menu no longer renders a role line. Identity and the menu
  itself are unchanged. The role information was never trustworthy, so removing
  the line is more honest than rendering an empty or invented one.
- `activeScope` is **required** on the wire and in the canonical shared type. The earlier
  "optional, per D-SRS-01's `scopeState`" clause is withdrawn by the 2026-11-30 reword
  (item #5); D-SRS-01's single-assignment cardinality is unchanged.

This is a divergence from the last generated client, so it must be confirmed
against the backend's authoritative OpenAPI before the next regeneration;
regenerating without the backend change will reintroduce the field. The
handwritten-adapter prohibition in Amendment 1.1.0 is not violated: nothing
here adapts or invents a response — the field is absent on both sides.
