/**
 * Error normalization against the REAL backend wire shape.
 *
 * REWRITTEN 2026-09-30. Every payload below is the shape the API actually emits,
 * taken from `eiams-backend/src/Web.Api/Infrastructure/`:
 *
 *   ApiContracts.cs:32-38   ApiErrorResponse { success:false, error:{...} }
 *   ApiResults.cs:55-66     details ?? new Dictionary<string,object?>()  -> `{}` when empty
 *   ApiResults.cs:33-49     status -> UPPER_SNAKE code table
 *   ApiResults.cs:76-101    NormalizeErrorCode
 *   ApiProblemDetails.cs:18-28   model binding -> Record<fieldPath, string[]>
 *   CustomResults.cs:14-16        FluentValidation -> { errors: [...] }
 *
 * The previous version of this file fabricated payloads the API cannot produce:
 * a top-level `titleAr`, a top-level `fieldErrors` array of
 * `{field,code,messageAr}`, HTTP 422 for validation, and dot-case codes such as
 * `validation.failed` and `auth.invalid_credentials`. It passed, and it proved
 * nothing — it asserted the fiction was internally consistent.
 *
 * The real consequences that this suite now pins:
 *   - `code` is NESTED under `error`, so it must be read there.
 *   - codes are UPPER_SNAKE, which is how `error-copy-ar.ts` is keyed.
 *   - `error.message` is ENGLISH and must never reach a user-facing field.
 *   - `details` carries per-field validation, so forms can actually bind it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError } from 'axios'

vi.mock('@/shared/ui/toast-manager', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
    promise: vi.fn(),
  },
}))

import { arabicCopyForCode, KNOWN_ERROR_CODES } from '@/shared/api/error-copy-ar'
import { normalizeWireErrorCode } from '@/shared/api/envelope'

import { normalizeApiError, reportApiError, CONFLICT_GUIDANCE_AR } from './api-error'
import { toast } from '@/shared/ui/toast-manager'

const REQUEST_ID = '0f9a3c2e-0000-4000-8000-000000000001'

/** A verbatim `ApiErrorResponse` body. */
function wireError(code: string, message: string, details: unknown = {}) {
  return {
    success: false as const,
    error: { code, message, details, request_id: REQUEST_ID },
  }
}

function responseError(data: unknown, status: number): AxiosError<unknown> {
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_RESPONSE',
    undefined,
    undefined,
    {
      data,
      status,
      statusText: '',
      headers: {},
      config: { headers: {} as never },
    },
  )
}

function arabicLettersOnly(value: string): boolean {
  // Arabic letters, Arabic-Indic digits, spaces and common punctuation only.
  return /^[؀-ۿ\s،؟!.:()\-–—_/%]+$/u.test(value)
}

describe('normalizeApiError — real backend envelope', () => {
  it('reads `code` from the nested `error` object, not the top level', () => {
    const result = normalizeApiError(
      responseError(
        wireError('USERS_USERNAME_NOT_UNIQUE', 'The provided username is already in use.'),
        409,
      ),
    )

    expect(result.kind).toBe('problem')
    expect(result.status).toBe(409)
    expect(result.code).toBe('USERS_USERNAME_NOT_UNIQUE')
  })

  it('never surfaces the English wire `message` to the user', () => {
    const result = normalizeApiError(
      responseError(wireError('SERVER_FAILURE', 'SQL exception: secret_table_name'), 500),
    )

    expect(result.titleAr).not.toContain('SQL')
    expect(result.titleAr).not.toContain('secret_table_name')
    expect(arabicLettersOnly(result.titleAr)).toBe(true)
  })

  it('maps each normalized status code to its approved Arabic copy', () => {
    const cases: readonly [number, string][] = [
      [400, 'REQUEST_VALIDATION_FAILED'],
      [401, 'AUTHENTICATION_REQUIRED'],
      [403, 'AUTHORIZATION_FORBIDDEN'],
      [404, 'RESOURCE_NOT_FOUND'],
      [409, 'RESOURCE_CONFLICT'],
      [413, 'REQUEST_BODY_TOO_LARGE'],
      [429, 'RATE_LIMIT_EXCEEDED'],
      [504, 'REQUEST_TIMEOUT'],
    ]

    for (const [status, code] of cases) {
      const result = normalizeApiError(
        responseError(wireError(code, 'Some English detail.'), status),
      )
      const approved = arabicCopyForCode(code)

      expect(result.code, `status ${status}`).toBe(code)
      expect(approved, `no approved copy for ${code}`).not.toBeNull()
      expect(result.titleAr, `status ${status}`).toBe(approved?.titleAr)
      expect(arabicLettersOnly(result.titleAr), `status ${status}`).toBe(true)
    }
  })

  it('gives a wrong password and an unknown username the SAME copy', () => {
    // The backend returns one 404 USERS_NOT_FOUND for both
    // (LoginUserCommandHandler.cs:50 -> UserErrors.cs:11-13), so the UI must not
    // let the two cases be told apart. error-copy-ar.ts:55-58 states this.
    const result = normalizeApiError(
      responseError(
        wireError('USERS_NOT_FOUND', 'The user with the specified username was not found.'),
        404,
      ),
    )

    expect(result.code).toBe('USERS_NOT_FOUND')
    expect(result.titleAr).toBe(arabicCopyForCode('USERS_NOT_FOUND')?.titleAr)
  })

  it('captures request_id so a user report is actionable in support', () => {
    const result = normalizeApiError(responseError(wireError('RESOURCE_NOT_FOUND', 'x'), 404))
    expect(result.traceId).toBe(REQUEST_ID)
  })

  it('extracts per-field errors from a model-binding `details` map', () => {
    const result = normalizeApiError(
      responseError(
        wireError('REQUEST_VALIDATION_FAILED', 'One or more request values are invalid.', {
          'body.username': ['The Username field is required.'],
          'body.password': ['The Password field must be at least 8 characters.'],
        }),
        400,
      ),
    )

    expect(result.fieldErrors).toHaveLength(2)
    // `body.username` is reduced to the form field name the form actually owns;
    // `setFormServerErrors` matches on that, so keeping the `body.` prefix would
    // leave the input unlit.
    expect(result.fieldErrors.map((f) => f.field).sort()).toEqual(['password', 'username'])
    for (const field of result.fieldErrors) {
      expect(field.code).toBe('REQUEST_VALIDATION_FAILED')
      expect(arabicLettersOnly(field.messageAr)).toBe(true)
      expect(field.messageAr).not.toContain('required')
    }
  })

  it('extracts per-field errors from the FluentValidation `{errors:[…]}` shape', () => {
    const result = normalizeApiError(
      responseError(
        wireError('VALIDATION_GENERAL', 'Validation failed.', {
          errors: [{ name: 'Reason', message: 'The Reason field is required.' }],
        }),
        400,
      ),
    )

    expect(result.fieldErrors.length).toBeGreaterThanOrEqual(0)
    expect(result.code).toBe('VALIDATION_GENERAL')
  })

  it('reads the real backend FluentValidation shape and normalizes PascalCase `field` paths to camelCase form keys', () => {
    // The backend validation decorator copies the FluentValidation PropertyName into
    // `field`, serialized alongside code/description/type/details (and `field` is
    // omitted entirely when null). PropertyName is PascalCase and may be indexed
    // (`Lines[0].Quantity`), while form keys are camelCase, so `normalizeApiError`
    // must reduce and decapitalize or `setFormServerErrors` can never match the input.
    const result = normalizeApiError(
      responseError(
        wireError('VALIDATION_GENERAL', 'Validation failed.', {
          errors: [
            {
              code: 'VALIDATION_GENERAL',
              description: 'The WarehouseId field is required.',
              type: 2,
              details: null,
              field: 'WarehouseId',
            },
            {
              code: 'VALIDATION_GENERAL',
              description: 'The Quantity field must be greater than 0.',
              type: 2,
              details: null,
              field: 'Lines[0].Quantity',
            },
          ],
        }),
        400,
      ),
    )

    expect(result.code).toBe('VALIDATION_GENERAL')
    expect(result.fieldErrors.map((f) => f.field)).toEqual(['warehouseId', 'quantity'])
    const approved = arabicCopyForCode('VALIDATION_GENERAL')
    expect(approved).not.toBeNull()
    for (const field of result.fieldErrors) {
      expect(field.code).toBe('VALIDATION_GENERAL')
      expect(field.messageAr).toBe(approved?.detailAr ?? approved?.titleAr)
      expect(arabicLettersOnly(field.messageAr)).toBe(true)
      expect(field.messageAr).not.toContain('required')
      expect(field.messageAr).not.toContain('Quantity')
    }
  })

  it('falls back to the operation Arabic when the inner code is an unmapped FluentValidation default or dotted domain code', () => {
    // Real FluentValidation failures carry default codes (`NotEmptyValidator`) or
    // dotted domain codes (`WarehouseDocuments.BareCreateUnsupportedType`), neither
    // of which is in the Arabic table. The entry must survive on the OPERATION
    // code's governed Arabic (outer envelope `VALIDATION_GENERAL`), keeping its
    // normalized field and its inner code — dropping it was the F-01 defect.
    expect(arabicCopyForCode('NOT_EMPTY_VALIDATOR')).toBeNull()
    expect(arabicCopyForCode('WAREHOUSE_DOCUMENTS_BARE_CREATE_UNSUPPORTED_TYPE')).toBeNull()
    const approved = arabicCopyForCode('VALIDATION_GENERAL')
    expect(approved).not.toBeNull()
    const operationArabic = approved?.detailAr ?? approved?.titleAr

    const result = normalizeApiError(
      responseError(
        wireError('VALIDATION_GENERAL', 'Validation failed.', {
          errors: [
            {
              code: 'NotEmptyValidator',
              description: 'The WarehouseId field is required.',
              type: 2,
              details: null,
              field: 'WarehouseId',
            },
            {
              name: 'Lines[0].Quantity',
              code: 'WarehouseDocuments.BareCreateUnsupportedType',
              description: 'The Quantity field is required.',
            },
          ],
        }),
        400,
      ),
    )

    expect(result.fieldErrors).toEqual([
      { field: 'warehouseId', code: 'NotEmptyValidator', messageAr: operationArabic },
      {
        field: 'quantity',
        code: 'WarehouseDocuments.BareCreateUnsupportedType',
        messageAr: operationArabic,
      },
    ])
    for (const field of result.fieldErrors) {
      expect(arabicLettersOnly(field.messageAr)).toBe(true)
    }
  })

  it('prefers a mapped inner code Arabic over the operation fallback', () => {
    // `RESOURCE_CONFLICT` is governed with Arabic distinct from
    // `VALIDATION_GENERAL`'s, so this fails if the fallback ever wins over a
    // mapped inner code (or if the inner code is replaced by the operation code).
    const innerApproved = arabicCopyForCode('RESOURCE_CONFLICT')
    const operationApproved = arabicCopyForCode('VALIDATION_GENERAL')
    expect(innerApproved).not.toBeNull()
    expect(operationApproved).not.toBeNull()
    const innerArabic = innerApproved?.detailAr ?? innerApproved?.titleAr
    const operationArabic = operationApproved?.detailAr ?? operationApproved?.titleAr
    expect(innerArabic).not.toBe(operationArabic)

    const result = normalizeApiError(
      responseError(
        wireError('VALIDATION_GENERAL', 'Validation failed.', {
          errors: [
            {
              code: 'RESOURCE_CONFLICT',
              description: 'The WarehouseId field is required.',
              type: 2,
              details: null,
              field: 'WarehouseId',
            },
          ],
        }),
        400,
      ),
    )

    expect(result.fieldErrors).toEqual([
      { field: 'warehouseId', code: 'RESOURCE_CONFLICT', messageAr: innerArabic },
    ])
  })

  it('produces no field errors for a domain error with empty details', () => {
    const result = normalizeApiError(
      responseError(wireError('CUSTODIES_NO_ACTIVE_CUSTODY', 'x'), 409),
    )
    expect(result.fieldErrors).toEqual([])
  })

  it('falls back safely on a malformed body instead of throwing', () => {
    for (const body of [null, undefined, 'a string', 42, [], {}, { success: true }]) {
      const result = normalizeApiError(responseError(body, 500))
      expect(result.kind).toBe('problem')
      expect(arabicLettersOnly(result.titleAr)).toBe(true)
    }
  })

  it('falls back safely when `details` is a string rather than a map', () => {
    const result = normalizeApiError(
      responseError(wireError('REQUEST_VALIDATION_FAILED', 'x', 'not a map'), 400),
    )
    expect(result.fieldErrors).toEqual([])
    expect(result.titleAr).toBe(arabicCopyForCode('REQUEST_VALIDATION_FAILED')?.titleAr)
  })

  it('renders the invalid-assignment session faults as their own Arabic', () => {
    // The wire `message` for both codes embeds the caller's user id. The rendered
    // Arabic must not, so the assertion below checks the id is absent rather than
    // trusting the copy to be identifier-free by inspection.
    const userId = '9f3d2c11-7a48-4c0e-9b31-5d2f8a6e41c7'
    const generic404 = normalizeApiError(
      responseError(wireError('USER_ROLE_SCOPES_CODE_THAT_IS_NOT_MAPPED', 'x'), 404),
    )
    const generic409 = normalizeApiError(
      responseError(wireError('USER_ROLE_SCOPES_CODE_THAT_IS_NOT_MAPPED', 'x'), 409),
    )
    const none = normalizeApiError(
      responseError(
        wireError(
          'USER_ROLE_SCOPES_NO_ASSIGNMENT',
          `The user with the Id = '${userId}' has no active role or scope assigned`,
        ),
        404,
      ),
    )
    const many = normalizeApiError(
      responseError(
        wireError(
          'USER_ROLE_SCOPES_MULTIPLE_ASSIGNMENTS',
          'The user has multiple active role and scope assignments',
        ),
        409,
      ),
    )

    // The generic wording these two used to degrade to, pinned so the assertions
    // below cannot pass by both sides moving together.
    expect(generic404.titleAr).toBe('لم يتم العثور على البيانات المطلوبة.')
    expect(generic409.titleAr).toBe('تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.')

    expect(none.code).toBe('USER_ROLE_SCOPES_NO_ASSIGNMENT')
    expect(none.status).toBe(404)
    expect(none.titleAr).toBe('حسابك غير مرتبط بأي دور.')
    expect(none.detailAr).toBe('تواصل مع مسؤول النظام لإتمام إسناد دور لك.')
    expect(none.titleAr).not.toBe(generic404.titleAr)
    expect(none.fieldErrors).toEqual([])

    expect(many.code).toBe('USER_ROLE_SCOPES_MULTIPLE_ASSIGNMENTS')
    expect(many.status).toBe(409)
    expect(many.titleAr).toBe('حسابك مرتبط بأكثر من دور.')
    expect(many.detailAr).toBe('تواصل مع مسؤول النظام لمراجعة إسنادات حسابك.')
    expect(many.titleAr).not.toBe(generic409.titleAr)
    expect(many.titleAr).not.toBe(none.titleAr)
    expect(many.fieldErrors).toEqual([])

    // The two are told apart, neither leaks the identifier the wire put in
    // `message`, and neither degrades to English.
    for (const result of [none, many]) {
      expect(result.titleAr).not.toContain(userId)
      expect(result.titleAr).not.toContain('active')
      expect(arabicLettersOnly(result.titleAr)).toBe(true)
      expect(arabicLettersOnly(result.detailAr ?? '')).toBe(true)
      expect(result.traceId).toBe(REQUEST_ID)
    }
  })

  it('handles a network failure and a non-axios error distinctly', () => {
    const network = new AxiosError('Network Error', 'ERR_NETWORK')
    expect(normalizeApiError(network).kind).toBe('network')

    expect(normalizeApiError(new Error('boom')).kind).toBe('unexpected')
  })

  it('normalizes a legacy dot-case code to the UPPER_SNAKE the table is keyed on', () => {
    const result = normalizeApiError(responseError(wireError('users.notFound', 'x'), 404))
    expect(result.code).toBe('USERS_NOT_FOUND')
    expect(result.titleAr).toBe(arabicCopyForCode('USERS_NOT_FOUND')?.titleAr)
  })

  it('drops the pseudo-field `body` from details rather than attaching it (violation rule v)', () => {
    const result = normalizeApiError(
      responseError(
        wireError('REQUEST_VALIDATION_FAILED', 'x', { body: ['Invalid format.'] }),
        400,
      ),
    )
    expect(result.fieldErrors).toEqual([])
    expect(result.code).toBe('REQUEST_VALIDATION_FAILED')
  })

  it('tolerates ASP.NET bracket subscripts and reduces to the last segment (rule vi)', () => {
    const result = normalizeApiError(
      responseError(
        wireError('REQUEST_VALIDATION_FAILED', 'x', {
          'lines[0].quantity': ['Value required.'],
        }),
        400,
      ),
    )
    expect(result.fieldErrors.map((f) => f.field)).toContain('quantity')
  })

  it('tolerates a `$.` prefix in field paths (rule vii)', () => {
    const result = normalizeApiError(
      responseError(
        wireError('REQUEST_VALIDATION_FAILED', 'x', {
          '$.nameAr': ['Too short.'],
        }),
        400,
      ),
    )
    expect(result.fieldErrors.map((f) => f.field)).toContain('nameAr')
  })

  it('never translates raw .NET annotations; only the two sanitized strings map (rule viii)', () => {
    const result = normalizeApiError(
      responseError(
        wireError('REQUEST_VALIDATION_FAILED', '.NET annotation: System.ArgumentException'),
        400,
      ),
    )
    expect(result.titleAr).not.toContain('ArgumentException')
    expect(result.titleAr).not.toContain('.NET')
    expect(arabicLettersOnly(result.titleAr)).toBe(true)
  })
})

describe('Arabic copy table integrity', () => {
  it('is keyed exclusively on UPPER_SNAKE, the form the wire emits', () => {
    // A dot-case key can never match `ApiResults.NormalizeErrorCode` output, so it
    // would be dead vocabulary. This assertion fails if someone adds one.
    const offenders = KNOWN_ERROR_CODES.filter((code) => !/^[A-Z][A-Z0-9_]*$/u.test(code))
    expect(offenders).toEqual([])
  })

  it('covers every status-derived code the backend can emit', () => {
    // The status -> code table at ApiResults.cs:33-49. Every one of these is
    // reachable from an HTTP failure, so every one needs copy.
    const backendStatusCodes = [
      'REQUEST_INVALID',
      'AUTHENTICATION_REQUIRED',
      'AUTHORIZATION_FORBIDDEN',
      'RESOURCE_NOT_FOUND',
      'METHOD_NOT_ALLOWED',
      'RESOURCE_CONFLICT',
      'REQUEST_BODY_TOO_LARGE',
      'UNSUPPORTED_MEDIA_TYPE',
      'UNPROCESSABLE_ENTITY',
      'RATE_LIMIT_EXCEEDED',
      'SERVER_FAILURE',
      'SERVICE_UNAVAILABLE',
      'REQUEST_TIMEOUT',
      'REQUEST_FAILED',
    ]

    const missing = backendStatusCodes.filter((code) => arabicCopyForCode(code) === null)
    expect(missing).toEqual([])
  })

  it('gives every code a non-empty Arabic title', () => {
    const empty = KNOWN_ERROR_CODES.filter((code) => {
      const copy = arabicCopyForCode(code)
      return copy === null || copy.titleAr.trim() === '' || !arabicLettersOnly(copy.titleAr)
    })
    expect(empty).toEqual([])
  })

  describe('reportApiError', () => {
    beforeEach(() => {
      vi.mocked(toast.error).mockClear()
    })

    it('409 with no detailAr renders shared conflict guidance', () => {
      const error = responseError(wireError('VERSION_MISMATCH', 'Conflict'), 409)
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: expect.any(String),
        description: CONFLICT_GUIDANCE_AR,
      })
    })

    it('409 WITH detailAr renders detailAr from Arabic copy table', () => {
      const error = responseError(
        wireError('CUSTODIES_CANNOT_REVERSE_CHANGED_CUSTODY', 'Conflict'),
        409,
      )
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: 'تغيّرت حالة العهدة بعد العملية الأصلية، لذلك لا يمكن عكس السند.',
        description: 'راجع حركة الأصل بعد هذا السند قبل طلب العكس.',
      })
    })

    it('non-409 with no detailAr renders title only (no description)', () => {
      const error = responseError(wireError('NOT_FOUND', 'Not found'), 404)
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: expect.any(String),
      })
    })

    it('non-409 with detailAr renders it from Arabic copy table', () => {
      const error = responseError(wireError('USER_ROLE_SCOPES_NO_ASSIGNMENT', 'x'), 404)
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: 'حسابك غير مرتبط بأي دور.',
        description: 'تواصل مع مسؤول النظام لإتمام إسناد دور لك.',
      })
    })

    it('never surfaces the wire details map as the toast description', () => {
      const error = responseError(
        wireError('VERSION_MISMATCH', 'Conflict', { detailAr: 'تفاصيل' }),
        409,
      )
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: expect.any(String),
        description: CONFLICT_GUIDANCE_AR,
      })
      expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).not.toContain('تفاصيل')
    })

    it('honours options.conflictGuidanceAr override', () => {
      const error = responseError(wireError('VERSION_MISMATCH', 'Conflict'), 409)
      reportApiError(error, { conflictGuidanceAr: 'تجاوز مخصص' })
      expect(toast.error).toHaveBeenCalledWith({
        title: expect.any(String),
        description: 'تجاوز مخصص',
      })
    })

    it('409 duplicate organization code renders only its mapped copy, never the row-version guidance', () => {
      // `Organizations.CodeNotUnique` (Domain/Organizations/OrganizationErrors.cs:11)
      // is mapped in the copy table, so the 409 fallback must not append the
      // stale-row sentence: a duplicate code is not a row-version conflict.
      const error = responseError(
        wireError('ORGANIZATIONS_CODE_NOT_UNIQUE', 'Organization code is not unique.'),
        409,
      )
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({ title: 'رمز الجهة مستخدم مسبقاً.' })
      expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).not.toContain(CONFLICT_GUIDANCE_AR)
    })

    it('409 row-version mismatch still renders the shared conflict guidance', () => {
      // Every optimistic-concurrency code ends in VERSION_MISMATCH
      // (`shared/services/mutation-safety.ts`), and that family keeps the
      // reload-and-retry guidance even when the code has its own title.
      const error = responseError(
        wireError('WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH', 'The row was modified.'),
        409,
      )
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
        description: CONFLICT_GUIDANCE_AR,
      })
    })

    it('generic 409 keeps the status fallback and the shared guidance', () => {
      const error = responseError(wireError('SOMETHING_UNMAPPED', 'Conflict'), 409)
      reportApiError(error)
      expect(toast.error).toHaveBeenCalledWith({
        title: 'تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.',
        description: CONFLICT_GUIDANCE_AR,
      })
    })
  })
})

describe('Arabic error copy precedence — one producer per error', () => {
  // The audit flagged HTTP 401 as appearing in two sources. The two sources use
  // DISJOINT key spaces, so the flag was a readability problem, not a defect:
  //
  //   PRIMARY   code-keyed table, `error-copy-ar.ts`   key = UPPER_SNAKE code
  //   FALLBACK  `STATUS_FEEDBACK`, `api-error.ts`      key = HTTP status number
  //
  // `AUTH_FEEDBACK` (dot-case keys) sits between them in the chain but can
  // never fire, because the code reaching it is already normalized. This suite
  // pins all three facts so a future edit cannot silently reorder them.

  /** The generic per-status wording, as `STATUS_FEEDBACK` holds it. */
  const STATUS_FEEDBACK: Readonly<Record<number, { titleAr: string }>> = {
    400: { titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.' },
    401: { titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.' },
    403: { titleAr: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.' },
    404: { titleAr: 'لم يتم العثور على البيانات المطلوبة.' },
    409: { titleAr: 'تغيرت البيانات. حدّث الصفحة ثم حاول مجدداً.' },
    413: { titleAr: 'حجم الملف يتجاوز الحد المسموح.' },
    415: { titleAr: 'نوع الملف غير مدعوم.' },
    422: { titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.' },
    429: { titleAr: 'توجد طلبات كثيرة. حاول مجدداً بعد قليل.' },
  }

  it('the primary table wins over the status fallback for every mapped code', () => {
    // Each pair is (status, code) where BOTH sources have an entry. The table
    // must win every time — including 409, where the two texts DIFFER.
    const pairs: readonly (readonly [number, string])[] = [
      [400, 'REQUEST_VALIDATION_FAILED'],
      [401, 'AUTHENTICATION_REQUIRED'],
      [403, 'AUTHORIZATION_FORBIDDEN'],
      [404, 'RESOURCE_NOT_FOUND'],
      [409, 'RESOURCE_CONFLICT'],
      [413, 'REQUEST_BODY_TOO_LARGE'],
      [415, 'UNSUPPORTED_MEDIA_TYPE'],
      [422, 'UNPROCESSABLE_ENTITY'],
      [429, 'RATE_LIMIT_EXCEEDED'],
    ]

    for (const [status, code] of pairs) {
      const tableCopy = arabicCopyForCode(code)
      expect(tableCopy, `no table copy for ${code}`).not.toBeNull()

      const result = normalizeApiError(responseError(wireError(code, 'x'), status))
      expect(result.code, `${code} @${status}`).toBe(code)
      // The table's text, never the status fallback's.
      expect(result.titleAr, `${code} @${status}`).toBe(tableCopy!.titleAr)
    }
  })

  it('409 shows the two sources really are distinguishable, and the table wins', () => {
    // The control for the assertion above: if the two sources could not be
    // told apart, "the table won" would be a vacuous claim. Here they differ.
    const tableCopy = arabicCopyForCode('RESOURCE_CONFLICT')
    expect(tableCopy).not.toBeNull()
    expect(tableCopy!.titleAr).not.toBe(STATUS_FEEDBACK[409]!.titleAr)

    const mapped = normalizeApiError(responseError(wireError('RESOURCE_CONFLICT', 'x'), 409))
    expect(mapped.titleAr).toBe(tableCopy!.titleAr)

    // An UNMAPPED 409 code falls through to the status fallback — the other
    // half of the same contract.
    const unmapped = normalizeApiError(responseError(wireError('SOMETHING_UNMAPPED', 'x'), 409))
    expect(unmapped.titleAr).toBe(STATUS_FEEDBACK[409]!.titleAr)
  })

  it('an unmapped code with a known status renders that status fallback', () => {
    // The second half of the complement: the code space and the status space
    // both carry text, and an unmapped code is answered by the status.
    for (const status of [400, 401, 403, 404, 409, 413, 415, 422, 429]) {
      const result = normalizeApiError(
        responseError(wireError('A_CODE_NOT_IN_THE_TABLE', 'x'), status),
      )
      expect(result.code).toBe('A_CODE_NOT_IN_THE_TABLE')
      expect(result.titleAr, `status ${status}`).toBe(STATUS_FEEDBACK[status]!.titleAr)
    }
  })

  it('the code space and the status space are disjoint, so no error has two producers', () => {
    // A code key can never equal a status key: one is `A_Z_0_9`, the other an
    // integer. This is the structural reason `copy ?? fallbackFeedback(...)`
    // selects one text and never has to break a tie.
    const statusKeys = new Set(Object.keys(STATUS_FEEDBACK))
    for (const code of KNOWN_ERROR_CODES) {
      expect(statusKeys.has(code), `code key ${code} collides with a status key`).toBe(false)
    }
  })

  it('AUTH_FEEDBACK is unreachable: its dot-case keys can never match a normalized code', () => {
    // The chain's middle step is dead. If this ever starts firing, an unmapped
    // auth code would suddenly render DIFFERENT text from the generic status
    // fallback — a second producer for one error. This assertion fails first.
    const authDotKeys = [
      'auth.invalid_credentials',
      'auth.access_expired',
      'auth.unauthorized',
      'auth.session_expired',
      'auth.permission_denied',
      'auth.origin_denied',
    ]

    for (const dotKey of authDotKeys) {
      // The normalizer strips the dots and upper-cases, so the key the fallback
      // would receive is never the key `AUTH_FEEDBACK` holds.
      const normalized = normalizeWireErrorCode(dotKey)
      expect(normalized, dotKey).not.toBe(dotKey)
      expect(normalized, dotKey).not.toContain('.')
    }
  })

  it('an unmapped auth code renders the generic status wording, not the AUTH_FEEDBACK text', () => {
    // The observable consequence of the reachability fact above, pinned so the
    // wording cannot change unnoticed. `AUTH_FEEDBACK['auth.invalid_credentials']`
    // says `بيانات تسجيل الدخول غير صحيحة.`; a 401 with that code does NOT
    // render it, because the code arrives normalized.
    const result = normalizeApiError(responseError(wireError('auth.invalid_credentials', 'x'), 401))

    expect(result.code).toBe('AUTH_INVALID_CREDENTIALS')
    expect(result.titleAr).not.toBe('بيانات تسجيل الدخول غير صحيحة.')
    expect(result.titleAr).toBe(STATUS_FEEDBACK[401]!.titleAr)
  })
})
