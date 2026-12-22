import axios from 'axios'

import { toast } from '@/shared/ui/toast-manager'
import { isConflictError, isConcurrencyConflict } from '@/shared/services/mutation-safety'
import { arabicCopyForCode } from '@/shared/api/error-copy-ar'
import { normalizeWireErrorCode, readApiError } from '@/shared/api/envelope'

export type ApiErrorKind = 'problem' | 'network' | 'unexpected'

/**
 * One field-level failure, in the shape the form layer maps onto an input.
 *
 * `field` is the form field the failure belongs to, `code` the wire error code
 * it was raised under, and `messageAr` the APPROVED Arabic for that code — never
 * the wire's English text, which is not user-facing copy.
 *
 * This is the frontend's OWN field-error shape, not a wire type: the API sends
 * `Record<fieldPath, string[]>` inside `error.details` (or a FluentValidation
 * `{ errors: [{ name, message }] }` list), and `normalizeApiError` is what turns
 * either of those into this. It used to be imported from the deleted generated
 * artifact; it lives here because this module is what produces it.
 */
export interface FieldError {
  readonly field: string
  readonly code: string
  readonly messageAr: string
}

export interface ApiError {
  readonly kind: ApiErrorKind
  readonly status: number | null
  readonly code: string | null
  readonly titleAr: string
  readonly detailAr: string | null
  readonly traceId: string | null
  readonly fieldErrors: readonly FieldError[]
}

type ArabicFeedback = Pick<ApiError, 'titleAr' | 'detailAr'>

const NETWORK_FEEDBACK: ArabicFeedback = {
  titleAr: 'تعذر الاتصال بالخدمة',
  detailAr: 'تحقق من اتصال الشبكة ثم حاول مجدداً.',
}

const UNEXPECTED_FEEDBACK: ArabicFeedback = {
  titleAr: 'حدث خطأ غير متوقع',
  detailAr: 'حاول مرة أخرى، أو تواصل مع الدعم الفني إذا استمرت المشكلة.',
}

// UNREACHABLE BY DESIGN — kept so the auth wording stays in the codebase, but
// it can never select the visible text.
//
// This map is keyed on DOT-CASE codes (`auth.invalid_credentials`), while the
// code handed to `fallbackFeedback` has already been normalized by
// `normalizeWireErrorCode` (`shared/api/envelope.ts:97`), which strips every
// non-alphanumeric character and upper-cases the rest. The normalized form of
// `auth.invalid_credentials` is `AUTH_INVALID_CREDENTIALS`, which is NOT a key
// here — so `AUTH_FEEDBACK[code]` is always `undefined`.
//
// The key spaces are therefore disjoint BY CONSTRUCTION, which is what
// guarantees a single deterministic Arabic string per error: this map can
// never compete with the code-keyed table in `error-copy-ar.ts`.
//
// Closing the CONTENT gap (an unmapped auth code currently falls through to
// the generic per-status wording) means adding entries to the
// `error-copy-ar.ts` TABLE — never re-keying this map, which would put two
// producers back in competition. Tracked as bead `eiams-frontend-z1hs`.
const AUTH_FEEDBACK: Readonly<Record<string, ArabicFeedback>> = {
  'auth.invalid_credentials': {
    titleAr: 'بيانات تسجيل الدخول غير صحيحة.',
    detailAr: null,
  },
  'auth.access_expired': {
    titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.',
    detailAr: null,
  },
  'auth.unauthorized': {
    titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.',
    detailAr: null,
  },
  'auth.session_expired': {
    titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.',
    detailAr: null,
  },
  'auth.permission_denied': {
    titleAr: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.',
    detailAr: null,
  },
  'auth.origin_denied': {
    titleAr: 'تعذر إتمام الطلب من هذا المصدر.',
    detailAr: null,
  },
}

// SECOND SOURCE — keyed on the HTTP STATUS NUMBER, so its key space cannot
// collide with the code-keyed table in `error-copy-ar.ts`. Consulted ONLY when
// the code lookup misses, so a mapped code is always answered by the table
// (PRIMARY) and never by this map.
//
// Where both have an entry the two texts are identical by construction, with
// one deliberate exception — 409, where the table's `RESOURCE_CONFLICT` says
// `تعارض في البيانات. راجع القيم المدخلة.` and this map's generic 409 says
// `تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.`. The table wins, so the
// generic 409 text is what a 409 with an UNMAPPED code renders.
const STATUS_FEEDBACK: Readonly<Record<number, ArabicFeedback>> = {
  400: { titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.', detailAr: null },
  401: { titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.', detailAr: null },
  403: { titleAr: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.', detailAr: null },
  404: { titleAr: 'لم يتم العثور على البيانات المطلوبة.', detailAr: null },
  409: { titleAr: 'تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.', detailAr: null },
  413: { titleAr: 'حجم الملف يتجاوز الحد المسموح.', detailAr: null },
  415: { titleAr: 'نوع الملف غير مدعوم.', detailAr: null },
  422: { titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.', detailAr: null },
  429: { titleAr: 'توجد طلبات كثيرة. حاول مجدداً بعد قليل.', detailAr: null },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

// `safeErrorCode` was removed 2026-09-30. It validated a code's CHARACTER SHAPE and
// returned it unchanged, which meant a dot-case code from an older backend and a
// UPPER_SNAKE code from the current one both passed validation while neither matched
// the other. `normalizeWireErrorCode` (from `shared/api/envelope.ts`) replaces it: it
// replicates the backend's own `ApiResults.NormalizeErrorCode` rule
// (`Web.Api/Infrastructure/ApiResults.cs:76-101`) and therefore produces exactly the
// form the `error-copy-ar.ts` table is keyed on. Validation that does not normalise
// is the reason a single string could silently select the wrong Arabic message.

/**
 * Reads one field-error entry from either wire shape.
 *
 * Two producers exist and both are real:
 *  - FluentValidation (`{ name, message }`) — the property path plus an English
 *    message, emitted by the validation filter.
 *  - The backend `Error` shape (`{ code, description, type, details, field }`) —
 *    the validation decorator now copies the FluentValidation PropertyName into
 *    `field`, so `field` carries a PascalCase, possibly indexed path
 *    (`WarehouseId`, `Lines[0].Quantity`).
 *  - The legacy snapshot (`{ field, code, messageAr }`) — the shape the
 *    provisional OpenAPI described, kept so an older fixture still resolves.
 *
 * The wire field is reduced through `toFormFieldName` (last path segment) and
 * decapitalized, because form keys are camelCase: `WarehouseId` must land on
 * the `warehouseId` input and `Lines[0].Quantity` on `quantity`. Legacy
 * already-camelCase fields pass through unchanged.
 *
 * The returned `messageAr` is the APPROVED Arabic for the error's code, not the
 * wire text: the backend's per-field messages are English and must never be
 * rendered in an Arabic-first UI.
 *
 * Arabic precedence: the entry's own code first (`NotEmptyValidator`-style
 * FluentValidation defaults and dotted domain codes such as
 * `WarehouseDocuments.BareCreateUnsupportedType` are usually ABSENT from the
 * Arabic table, so a miss there cannot be allowed to drop the entry). On an
 * inner-code miss the copy falls back to `operationCode` — the outer envelope
 * code, e.g. governed `VALIDATION_GENERAL` — while the returned entry keeps
 * the normalized field and the inner code. Only when BOTH lookups miss is the
 * entry dropped.
 */
function toFieldError(value: unknown, operationCode: string): FieldError | null {
  if (!isRecord(value)) {
    return null
  }

  const wireField = nonEmptyString(value['field']) ?? nonEmptyString(value['name'])
  if (wireField === null) {
    return null
  }

  const reduced = toFormFieldName(wireField)
  const field = reduced.charAt(0).toLowerCase() + reduced.slice(1)

  const code = nonEmptyString(value['code']) ?? operationCode
  // Inner code first; on a table miss (the common FluentValidation case) fall
  // back to the operation code's copy. The entry survives with its inner code
  // intact; it is dropped only when both lookups miss.
  const copy =
    arabicCopyForCode(normalizeWireErrorCode(code)) ??
    arabicCopyForCode(normalizeWireErrorCode(operationCode))
  const messageAr = copy?.detailAr ?? copy?.titleAr

  return messageAr === null || messageAr === undefined ? null : { field, code, messageAr }
}

function fieldErrors(value: unknown, operationCode: string): readonly FieldError[] {
  if (!Array.isArray(value)) {
    return []
  }

  return value.flatMap((item) => {
    const fieldError = toFieldError(item, operationCode)
    return fieldError === null || isPseudoField(fieldError.field) ? [] : [fieldError]
  })
}

// THE FALLBACK CHAIN — only ever reached when the PRIMARY lookup
// (`arabicCopyForCode`, the code-keyed table in `error-copy-ar.ts`) misses.
//
//   1. `AUTH_FEEDBACK[code]` — UNREACHABLE: it is keyed on dot-case, but `code`
//      here is already normalized to UPPER_SNAKE. Kept so the branch documents
//      itself; `api-error.test.ts` pins that it cannot fire.
//   2. `status >= 500` — the generic server-fault wording.
//   3. `STATUS_FEEDBACK[status]` — the generic per-status wording.
//   4. `UNEXPECTED_FEEDBACK` — the last resort.
//
// The chain never competes with the primary table, so an error resolves to
// exactly ONE Arabic string.
function fallbackFeedback(status: number, code: string | null): ArabicFeedback {
  if (code !== null) {
    const authFeedback = AUTH_FEEDBACK[code]
    if (authFeedback !== undefined) {
      return authFeedback
    }
  }

  if (status >= 500) {
    return {
      titleAr: 'تعذر إتمام العملية حالياً.',
      detailAr: 'حاول مجدداً بعد قليل، أو تواصل مع الدعم الفني إذا استمرت المشكلة.',
    }
  }

  return STATUS_FEEDBACK[status] ?? UNEXPECTED_FEEDBACK
}

// `fallbackApiError` and `problemFromPayload` were removed 2026-09-30.
//
// Both read `status`, `code`, `titleAr`, `traceId` and `fieldErrors` from the TOP
// LEVEL of the response body. The backend never puts them there: `code` is nested
// under `error`, `titleAr`/`traceId` are frontend-only concepts that do not exist on
// the wire at all, and `status` lives in the HTTP status line, not the body. So
// `problemFromPayload` returned null on every response, `safeErrorCode` read
// `undefined`, and every error in the application fell through to a generic
// per-status Arabic string. `problemFromWire` replaces both and reads the shape the
// API actually emits.

/**
 * Reads the backend's REAL error envelope and renders Arabic feedback from it.
 *
 * The wire shape is `ApiErrorResponse` (`Web.Api/Infrastructure/ApiContracts.cs:32-38`):
 *
 * ```json
 * {"success":false,
 *  "error":{"code":"USERS_NOT_FOUND","message":"…English…",
 *           "details":{},"request_id":"…"}}
 * ```
 *
 * Three facts drive this function, each verified against the backend source:
 *
 *  1. `code` is NESTED under `error`, never at the top level. `ApiResults.Error`
 *     and `ApiResults.ErrorFromStatusCode` are the only producers
 *     (`ApiResults.cs:55-66`, `:33-49`), and both nest.
 *  2. `code` is UPPER_SNAKE_CASE, normalized server-side by
 *     `ApiResults.NormalizeErrorCode` (`ApiResults.cs:76-101`). The
 *     `error-copy-ar.ts` table is keyed on exactly that form, so the code is
 *     normalized again here only as a defence, never as a translation.
 *  3. `error.message` is ENGLISH, authored in C#. It must never reach a
 *     user-facing field in an Arabic-first UI, so it is deliberately NOT used as
 *     `titleAr`. The Arabic copy is selected by `code` from `error-copy-ar.ts`.
 *
 * The previous implementation read `status`, `titleAr`, `traceId` and `code` from
 * the TOP LEVEL of the payload. None of those exist there, so `problemFromPayload`
 * always returned null, `safeErrorCode` always read `undefined`, and every error in
 * the application degraded to a generic per-status Arabic string — including a
 * wrong password rendering as "you do not have the required permission".
 */
function problemFromWire(payload: unknown, status: number): ApiError {
  const wire = readApiError(payload)
  const code = normalizeWireErrorCode(wire?.code)
  // THE PRECEDENCE, IN ONE PLACE. PRIMARY = the code-keyed table in
  // `error-copy-ar.ts` (looked up by the NORMALIZED code). Only a miss falls
  // through to `fallbackFeedback`, which is keyed by HTTP STATUS.
  //
  // The two key spaces are disjoint — `A_Z_0_9` codes vs integer statuses — so
  // `??` cannot pick between two texts for one error: exactly one producer
  // supplies the visible Arabic. `AUTH_FEEDBACK` is a third map in the chain
  // but is unreachable (dot-case keys vs a normalized code); see its comment.
  const copy = arabicCopyForCode(code)
  const feedback = copy ?? fallbackFeedback(status, code)

  return {
    kind: 'problem',
    status,
    code,
    titleAr: feedback.titleAr,
    detailAr: feedback.detailAr,
    // The backend emits this on every response (`ApiResults.cs`), and it equals
    // `meta.request_id` on success and `error.request_id` on failure. Surfacing
    // it is what makes a user report actionable in support.
    traceId: wire?.request_id ?? null,
    fieldErrors: detailsToFieldErrors(wire?.details, code ?? 'REQUEST_VALIDATION_FAILED'),
  }
}

/**
 * Reduces a model-binding error path to the form field it belongs to.
 *
 * ASP.NET emits `body.code`, `lines[0].quantity`, and `warehouseId` depending on
 * where the failure was bound. `setFormServerErrors` matches on the form's own
 * field name, so `body.code` would never light up the `code` input and the user
 * would see an empty form with only a toast. Taking the LAST segment of a dotted
 * or indexed path is what makes the mapping usable.
 */
function toFormFieldName(path: string): string {
  const segments = path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((segment) => segment.length > 0)

  return segments.at(-1) ?? path
}

/**
 * ASP.NET's model-level pseudo-field. It is not a form field, so attaching it
 * would point the user at an input that does not exist. A path like
 * `body.code` still reduces to `code`, which IS a real field.
 */
function isPseudoField(field: string): boolean {
  return field === 'body'
}

/**
 * Extracts per-field validation errors from `error.details`.
 *
 * Two real backend shapes reach this field and both must be tolerated:
 *
 *  - `Record<fieldPath, string[]>` — `ApiProblemDetails.ToValidationResponse`
 *    (`Web.Api/Infrastructure/ApiProblemDetails.cs:18-28`). This is the
 *    model-binding failure path (`REQUEST_VALIDATION_FAILED`, 400).
 *  - `{ errors: [{ name, message }] }` — `CustomResults.Problem` for a
 *    FluentValidation `ValidationError` (`CustomResults.cs:14-16`).
 *
 * A domain error with nothing to report sends `details: {}`, never absent
 * (`ApiResults.cs:65`).
 *
 * This is what `setFormServerErrors` consumes, so before this existed no form could
 * ever show a server-side field error — the mapping produced an empty list for
 * every response.
 *
 * `operationCode` MUST be passed in. `details` is the INNER details map, not an
 * envelope, so reading the code from it (`readApiError(details)?.code`) always
 * returned null and every field error silently fell back to the generic
 * `REQUEST_VALIDATION_FAILED` copy — which is why forms showed "راجع البيانات
 * المدخلة" instead of the specific approved reason for the operation.
 */
function detailsToFieldErrors(details: unknown, operationCode: string): readonly FieldError[] {
  if (Array.isArray(details)) {
    return fieldErrors(details, operationCode)
  }

  if (!isRecord(details)) {
    return []
  }

  // FluentValidation shape: `{ errors: [{ name, message }] }`
  if (Array.isArray(details['errors'])) {
    return fieldErrors(details['errors'], operationCode)
  }

  const wireCode = operationCode
  const copy = arabicCopyForCode(wireCode)
  const messageAr = copy?.detailAr ?? copy?.titleAr ?? null

  if (messageAr === null) {
    return []
  }

  const mapped: FieldError[] = []
  for (const [path, messages] of Object.entries(details)) {
    if (!Array.isArray(messages)) {
      continue
    }
    // The backend's per-field messages are ENGLISH (`ApiProblemDetails.SanitizeMessage`,
    // `ApiProblemDetails.cs:51-61`), and no approved Arabic per-field dictionary exists.
    // Rendering them would put English in an Arabic-first UI — the exact defect this
    // function exists to fix. So the field is identified by its wire path and the
    // APPROVED Arabic for the operation's error code is shown. The specific English
    // string stays available in the support log, correlated by `request_id`.
    const field = toFormFieldName(path)
    if (isPseudoField(field)) {
      continue
    }
    mapped.push({ field, code: wireCode, messageAr })
  }
  return mapped
}

/**
 * Converts unknown transport failures into contract-backed Arabic feedback.
 *
 * This function deliberately has no toast, router, query-cache, or form side
 * effects. A feature boundary chooses whether to show the feedback, map the
 * returned `fieldErrors` through `setFormServerErrors`, or recover from a
 * status/code-specific condition.
 */
export function normalizeApiError(error: unknown): ApiError {
  if (!axios.isAxiosError(error)) {
    return {
      kind: 'unexpected',
      status: null,
      code: null,
      ...UNEXPECTED_FEEDBACK,
      traceId: null,
      fieldErrors: [],
    }
  }

  const response = error.response
  if (response === undefined || !Number.isInteger(response.status)) {
    return {
      kind: 'network',
      status: null,
      code: null,
      ...NETWORK_FEEDBACK,
      traceId: null,
      fieldErrors: [],
    }
  }

  return problemFromWire(response.data, response.status)
}

export const CONFLICT_GUIDANCE_AR = 'تغيّرت البيانات على الخادم. أعد تحميل البيانات ثم حاول مجدداً.'

export interface ReportApiErrorOptions {
  /** Arabic guidance for a 409 that carries no detail of its own. */
  readonly conflictGuidanceAr?: string
}

/**
 * Shared error-toast reporter.
 *
 * A 409 with no `detailAr` renders the shared conflict guidance when the
 * code-keyed table has no copy for its code OR the code is an optimistic-
 * concurrency (`*VERSION_MISMATCH`) conflict. A mapped, non-concurrency 409
 * (a duplicate code, a state conflict) keeps only the table's own message:
 * the stale-row sentence would misattribute its cause. An unmapped 409 keeps
 * the adjustment site's original behaviour of showing the shared guidance.
 */
export function reportApiError(error: unknown, options: ReportApiErrorOptions = {}): void {
  const apiError = normalizeApiError(error)
  let description = apiError.detailAr
  // The code-keyed table is the PRIMARY producer of Arabic copy. When it
  // already speaks for this code, the shared row-version guidance must not be
  // appended on top: a duplicate code is not a stale row, and the two
  // sentences would contradict each other. The guidance stays for a genuine
  // concurrency conflict and for a 409 whose code the table cannot name.
  const hasMappedCopy = arabicCopyForCode(apiError.code) !== null
  if (
    description === null &&
    isConflictError(error) &&
    (!hasMappedCopy || isConcurrencyConflict(error))
  ) {
    description = options.conflictGuidanceAr ?? CONFLICT_GUIDANCE_AR
  }
  toast.error({
    title: apiError.titleAr,
    ...(description === null ? {} : { description }),
  })
}
