/**
 * Arabic user-facing copy for backend error codes.
 *
 * KEY SPACE: UPPER_SNAKE_CASE wire codes (e.g. `AUTHENTICATION_REQUIRED`),
 * produced by `normalizeWireErrorCode` (`shared/api/envelope.ts:97`) from the
 * nested `error.code` of the backend envelope. That normalizer STRIPS every
 * non-alphanumeric character and upper-cases the rest, so a code is always
 * `A_Z_0_9` here — a dot-key can never reach this table.
 *
 * PRECEDENCE (the whole contract, in one place). This table is the PRIMARY
 * producer of user-facing Arabic text, and the OTHER producer is
 * `src/shared/services/api-error.ts`. That module resolves text in exactly this
 * order, and stops at the first hit:
 *
 *   1. THIS TABLE, by code — `arabicCopyForCode(code)`.
 *   2. `AUTH_FEEDBACK`, by the same code — NEVER REACHED (see below).
 *   3. `STATUS_FEEDBACK`, by HTTP status number.
 *   4. `UNEXPECTED_FEEDBACK` — the last resort.
 *
 * Step 2 is dead code, and that is deliberate, not an oversight: `AUTH_FEEDBACK`
 * is keyed on dot-case (`auth.invalid_credentials`), while the code handed to
 * the fallback has already been normalized to `AUTH_INVALID_CREDENTIALS` by
 * `normalizeWireErrorCode`. The two key spaces can therefore never meet, so
 * exactly ONE of steps 1/3/4 can ever supply the text for a given error. The
 * consequence — that an unmapped auth code falls through to the generic
 * per-status wording — is a CONTENT gap, tracked as bead
 * `eiams-frontend-z1hs`; fixing it means adding table entries, never
 * re-keying `AUTH_FEEDBACK`.
 *
 * Because step 1 always wins, the visible Arabic for a mapped code is decided
 * HERE and nowhere else. For the codes that also have a `STATUS_FEEDBACK`
 * entry the two texts are identical by construction except for 409 (see
 * `api-error.ts` for the full map).
 *
 * WHY THIS FILE EXISTS. D-AUTH-01 and D-OAS-01 assumed the server supplies
 * Arabic (`ProblemDetails.titleAr` / `detailAr`). The real API does not: it
 * returns an English `message` alongside a machine code. Since the product is
 * Arabic-first and `SAD.md` forbids surfacing raw server internals, the mapping
 * is owned here, in the frontend, keyed by code.
 *
 * This deliberately inverts an approved decision and is recorded as such in
 * `docs/backend-contract-reconciliation.md` §5. The alternative — asking the API
 * to carry Arabic — would couple user-facing language to the API and still leave
 * the frontend unable to speak about a code it has not seen.
 *
 * Keys are UPPER_SNAKE_CASE because `normalizeWireErrorCode` reduces the
 * backend's code to that form before lookup.
 *
 * SECURITY. Anything authentication-related must be indistinguishable between
 * "no such user" and "wrong password". The API returns a distinct
 * `404 USERS_NOT_FOUND` for an unknown username, which is a username-enumeration
 * oracle, so that code resolves to the same neutral copy as a generic miss.
 */

export interface ArabicErrorCopy {
  titleAr: string
  detailAr: string | null
}

const AUTH: Readonly<Record<string, ArabicErrorCopy>> = {
  AUTHENTICATION_REQUIRED: {
    titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.',
    detailAr: null,
  },
  AUTHORIZATION_FORBIDDEN: {
    titleAr: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.',
    detailAr: null,
  },
  REFRESH_TOKEN_ORIGIN_REJECTED: {
    titleAr: 'تعذر إتمام الطلب من هذا المصدر.',
    detailAr: 'افتح التطبيق من عنوانه المعتمد ثم حاول مجدداً.',
  },
  USERS_INVALID_REFRESH_TOKEN: {
    titleAr: 'انتهت الجلسة. يرجى تسجيل الدخول مجدداً.',
    detailAr: null,
  },
  USERS_SUSPENDED: {
    titleAr: 'الحساب موقوف. راجع مسؤول النظام لتفعيله.',
    detailAr: null,
  },
  USERS_ADMINISTRATION_REQUIRES_ENTERPRISE_SCOPE: {
    titleAr: 'إدارة المستخدمين تتطلب نطاق المؤسسة.',
    detailAr: null,
  },
  // Deliberately identical to a generic miss: the API's distinct 404 must not
  // become a confirmation that a username exists.
  USERS_NOT_FOUND: {
    titleAr: 'لم يتم العثور على البيانات المطلوبة.',
    detailAr: null,
  },
  USERS_NOT_FOUND_BY_EMAIL: {
    titleAr: 'لم يتم العثور على البيانات المطلوبة.',
    detailAr: null,
  },
  USERS_UNAUTHORIZED: {
    titleAr: 'لا تملك الصلاحية اللازمة لتنفيذ هذا الإجراء.',
    detailAr: null,
  },
}

const REQUEST: Readonly<Record<string, ArabicErrorCopy>> = {
  REQUEST_INVALID: {
    titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.',
    detailAr: null,
  },
  REQUEST_VALIDATION_FAILED: {
    titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.',
    detailAr: null,
  },
  VALIDATION_GENERAL: {
    titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.',
    detailAr: null,
  },
  UNPROCESSABLE_ENTITY: {
    titleAr: 'تعذر تنفيذ الطلب. راجع البيانات المدخلة.',
    detailAr: null,
  },
  METHOD_NOT_ALLOWED: {
    titleAr: 'طريقة الطلب غير مدعومة.',
    detailAr: null,
  },
  REQUEST_BODY_TOO_LARGE: {
    titleAr: 'حجم الملف يتجاوز الحد المسموح.',
    detailAr: null,
  },
  UNSUPPORTED_MEDIA_TYPE: {
    titleAr: 'نوع الملف غير مدعوم.',
    detailAr: null,
  },
  RESOURCE_NOT_FOUND: {
    titleAr: 'لم يتم العثور على البيانات المطلوبة.',
    detailAr: null,
  },
  RESOURCE_CONFLICT: {
    titleAr: 'تعارض في البيانات. راجع القيم المدخلة.',
    detailAr: null,
  },
  // Row-version conflicts share one message on purpose: a stale version and a
  // genuine state conflict are both "reload and look again", and distinguishing
  // them would leak whether another user's write actually landed.
  CUSTODIES_ROW_VERSION_MISMATCH: {
    titleAr: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  INVENTORY_COUNTS_ROW_VERSION_MISMATCH: {
    titleAr: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  USERS_EMAIL_NOT_UNIQUE: {
    titleAr: 'البريد الإلكتروني مستخدم مسبقاً.',
    detailAr: null,
  },
  USERS_USERNAME_NOT_UNIQUE: {
    titleAr: 'اسم المستخدم مستخدم مسبقاً.',
    detailAr: null,
  },
  RATE_LIMIT_EXCEEDED: {
    titleAr: 'توجد طلبات كثيرة. حاول مجدداً بعد قليل.',
    detailAr: null,
  },
  SERVER_FAILURE: {
    titleAr: 'تعذر إتمام العملية حالياً.',
    detailAr: 'حاول مجدداً بعد قليل، أو تواصل مع الدعم الفني إذا استمرت المشكلة.',
  },
  // Frontend-SYNTHESIZED, not emitted by the API: `api.client.ts` turns a
  // non-JSON response (a proxy answering `200 text/html`) into a 502 carrying
  // this code, because there is no wire code to read. It needs its own Arabic
  // or the failure degrades to the generic `status >= 500` string, which blames
  // the server for what is more often a routing problem.
  GATEWAY_UNEXPECTED_RESPONSE: {
    titleAr: 'استجابة الخدمة غير صالحة.',
    detailAr: 'لم تُرجع الخدمة البيانات المتوقعة. تحقق من إعدادات الخادم ثم أعد المحاولة.',
  },
  SERVICE_UNAVAILABLE: {
    titleAr: 'الخدمة غير متاحة مؤقتاً. حاول مجدداً بعد قليل.',
    detailAr: null,
  },
  REQUEST_TIMEOUT: {
    titleAr: 'استغرق الطلب وقتاً طويلاً. حاول مجدداً.',
    detailAr: null,
  },
  REQUEST_FAILED: {
    titleAr: 'تعذر إتمام الطلب.',
    detailAr: null,
  },
}

const DOMAIN: Readonly<Record<string, ArabicErrorCopy>> = {
  // --- Uniqueness conflicts. The API raises these as a 409 code on the whole
  // request, NOT as a per-field error, so the message is a dialog-level title
  // and no `fieldErrors` entry is produced. Each key is the normalized form of
  // the dotted code in the matching `*Errors.cs`.
  MATERIAL_DOMAINS_CODE_NOT_UNIQUE: {
    titleAr: 'رمز المجال مستخدم مسبقاً.',
    detailAr: null,
  },
  SITES_CODE_NOT_UNIQUE: {
    titleAr: 'رمز الموقع مستخدم مسبقاً.',
    detailAr: null,
  },
  ORGANIZATIONS_CODE_NOT_UNIQUE: {
    titleAr: 'رمز الجهة مستخدم مسبقاً.',
    detailAr: null,
  },
  ORGANIZATIONS_FORBIDDEN: {
    titleAr: 'لا تملك صلاحية إدارة الجهات.',
    detailAr: null,
  },
  // --- Organizational units. The create/update/status routes emit these codes
  // as a whole-request failure (409 conflict / 403 forbidden), not as a per-field
  // error, so the wording belongs here as a dialog-level title. `Forbidden` also
  // covers a unit outside the caller's active site scope: naming the scope is
  // more useful here than the generic permission wording.
  ORGANIZATIONAL_UNITS_CODE_NOT_UNIQUE: {
    titleAr: 'رمز الوحدة التنظيمية مستخدم مسبقاً.',
    detailAr: 'الرمز مستخدم بالفعل لوحدة نشطة أخرى في الموقع نفسه.',
  },
  ORGANIZATIONAL_UNITS_FORBIDDEN: {
    titleAr: 'لا تملك صلاحية إدارة الوحدات التنظيمية في هذا النطاق.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_NOT_FOUND: {
    titleAr: 'لم يتم العثور على الوحدة التنظيمية.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_SITE_NOT_FOUND: {
    titleAr: 'لم يتم العثور على الموقع المحدّد.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_PARENT_NOT_FOUND: {
    titleAr: 'لم يتم العثور على الوحدة الأم المحدّدة.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_PARENT_IN_DIFFERENT_SITE: {
    titleAr: 'الوحدة الأم لا تتبع الموقع المحدّد.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_UNIT_TYPE_NOT_SUPPORTED: {
    titleAr: 'نوع الوحدة التنظيمية غير معتمد.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_PARENT_TYPE_NOT_HIGHER: {
    titleAr: 'نوع الوحدة الأم يجب أن يكون أعلى من نوع الوحدة.',
    detailAr: null,
  },
  ORGANIZATIONAL_UNITS_TYPE_CHANGE_NOT_COMPATIBLE: {
    titleAr: 'نوع الوحدة غير متوافق مع الوحدات التابعة المباشرة.',
    detailAr: null,
  },
  WAREHOUSES_CODE_NOT_UNIQUE: {
    titleAr: 'رمز المستودع مستخدم مسبقاً.',
    detailAr: null,
  },
  ROLES_NAME_NOT_UNIQUE: {
    titleAr: 'اسم الدور مستخدم مسبقاً.',
    detailAr: null,
  },
  // `Roles.SeededRoleScopeTypesImmutable` (Tranche C, owner ruling 2026-10-05).
  // A seeded reference role's assignable scopes are fixed at creation. The wording names the
  // constraint rather than the failure, because from the operator's side the request looked
  // like an ordinary role edit.
  ROLES_SEEDED_ROLE_SCOPE_TYPES_IMMUTABLE: {
    titleAr: 'نطاقات هذا الدور المدمج ثابتة ولا يمكن تغييرها.',
    detailAr: 'نطاقات الأدوار المدمجة تُحدَّد عند إنشائها ولا تتغيَّر لاحقاً.',
  },
  // `Permissions.NotFound` — the requested permission id is not in the
  // catalog, so the submitted matrix cannot be saved as-is.
  PERMISSIONS_NOT_FOUND: {
    titleAr: 'إحدى الصلاحيات غير متاحة.',
    detailAr: 'حدّث قائمة الصلاحيات ثم أعد المحاولة.',
  },
  ROLES_BUILT_IN_ROLE_IMMUTABLE: {
    titleAr: 'لا يمكن تعديل الأدوار المدمجة في النظام.',
    detailAr: null,
  },
  ROLES_ORGANIZATIONAL_UNIT_ASSIGNMENT_NOT_ALLOWED: {
    titleAr: 'لا يمكن إسناد هذا الدور إلى وحدة تنظيمية.',
    detailAr: null,
  },
  ROLES_ALLOWED_SCOPE_TYPES_CONFLICT_WITH_ASSIGNMENTS: {
    titleAr: 'أنواع النطاق المسموحة للدور تتعارض مع إسناداته الحالية.',
    detailAr: 'راجع إسنادات الدور ثم أعد المحاولة.',
  },
  // Role metadata updates and permission replacement advance ONE aggregate version, so a
  // stale write here can be either. Same shared wording as the other row-version codes:
  // distinguishing them would leak whether someone else's change actually landed.
  ROLES_ROW_VERSION_MISMATCH: {
    titleAr: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  // A submitted code is not part of the active vocabulary. The replacement is refused
  // whole, so there is no field for the message to land on.
  ROLES_UNKNOWN_PERMISSION_CODES: {
    titleAr: 'إحدى رموز الصلاحيات غير معروفة.',
    detailAr: 'حدّث كتالوج الصلاحيات ثم أعد المحاولة.',
  },
  // A submitted code is catalogued but can never take effect at any scope this role may be
  // assigned at. Accepting it would record a grant that grants nothing while looking like a
  // working one in the audit trail and in every permission surface.
  ROLES_PERMISSION_CODES_NOT_ALLOWED_FOR_ROLE_SCOPES: {
    titleAr: 'إحدى الصلاحيات لا يمكن إسنادها لهذا الدور.',
    detailAr: 'نطاق الصلاحية لا يطابق نطاق الدور. راجع النطاقات المسموح بها لكل صلاحية.',
  },
  USERS_SELF_SUSPENSION_NOT_ALLOWED: {
    titleAr: 'لا يمكنك إيقاف حسابك بنفسك.',
    detailAr: null,
  },
  // --- Role grants. The API raises these on the grant as a whole, so there is
  // no field for the message to land on.
  USER_ROLE_SCOPES_ROW_VERSION_MISMATCH: {
    titleAr: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_RESOURCE_OUTSIDE_SCOPE: {
    titleAr: 'المورد المطلوب خارج نطاق صلاحيتك.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_ASSIGNMENT_OUTSIDE_ADMINISTRATOR_SCOPE: {
    titleAr: 'الإسناد المطلوب خارج نطاق صلاحيتك الإدارية.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_ROLE_NOT_ALLOWED_AT_SCOPE: {
    titleAr: 'لا يمكن إسناد هذا الدور في النطاق المحدد.',
    detailAr: 'اختر دوراً مسموحاً في هذا النطاق.',
  },
  USER_ROLE_SCOPES_ALREADY_GRANTED: {
    titleAr: 'هذا الدور ممنوح بالفعل في هذا النطاق.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_ORGANIZATIONAL_UNIT_ASSIGNMENT_NOT_ALLOWED: {
    titleAr: 'لا يمكن إسناد وحدة تنظيمية كنطاق للمستخدم.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_SCOPE_ID_REQUIRED: {
    titleAr: 'معرّف النطاق مطلوب لإسنادات الموقع والمستودع.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_SCOPE_ID_MUST_BE_NULL: {
    titleAr: 'لا يمكن تحديد نطاق مع إسناد على مستوى المؤسسة.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_SCOPE_TARGET_INACTIVE: {
    titleAr: 'النطاق المحدّد غير نشط.',
    detailAr: null,
  },
  USER_ROLE_SCOPES_CANNOT_REMOVE_LAST_ENTERPRISE_ADMINISTRATOR: {
    titleAr: 'لا يمكن إزالة آخر إسناد لمدير المؤسسة.',
    detailAr: null,
  },
  // Raised by the SESSION PROJECTION, not by the grant form: `GetSessionController`
  // and `RefreshTokenCommandHandler` build the caller's own assignment set and
  // refuse when it is not exactly one row. Both are administrator-configuration
  // faults, so the copy names the state of the caller's account and routes the
  // user to an administrator instead of offering a retry.
  // `GetUserSessionQueryHandler` only ever inspects `userContext.UserId`, so these
  // two codes speak about the caller and cannot be steered at another account —
  // no identifier, role name or assignment count is therefore put in the copy.
  USER_ROLE_SCOPES_NO_ASSIGNMENT: {
    titleAr: 'حسابك غير مرتبط بأي دور.',
    detailAr: 'تواصل مع مسؤول النظام لإتمام إسناد دور لك.',
  },
  USER_ROLE_SCOPES_MULTIPLE_ASSIGNMENTS: {
    titleAr: 'حسابك مرتبط بأكثر من دور.',
    detailAr: 'تواصل مع مسؤول النظام لمراجعة إسنادات حسابك.',
  },
  USERS_EMPLOYEE_ALREADY_LINKED: {
    titleAr: 'هذا الموظف مرتبط بحساب مستخدم آخر.',
    detailAr: null,
  },
  WAREHOUSES_SITE_INACTIVE: {
    titleAr: 'الموقع المحدّد غير نشط.',
    detailAr: null,
  },
  // Warehouse capability grants (`WarehouseCapabilityErrors`). These are the
  // per-capability write outcomes the capability editor surfaces; `addOperation`
  // binds an int ordinal and `removeOperation` binds the enum name, but the READ
  // paths are what produce these. Keyed off the normalized form of the dotted
  // backend code. `ALREADY_GRANTED.detailAr`/`ALREADY_REVOKED` come back as 409,
  // the domain ones as 404/400, so a caller must key on `code`, never the HTTP
  // class (ErrorType.Problem maps to 400, not 422).
  WAREHOUSE_CAPABILITIES_NOT_FOUND: {
    titleAr: 'لم يتم العثور على القدرة المطلوبة.',
    detailAr: null,
  },
  WAREHOUSE_CAPABILITIES_ALREADY_GRANTED: {
    titleAr: 'هذه القدرة ممنوحة بالفعل.',
    detailAr: 'هذه القدرة ممنوحة مسبقًا لهذا المستودع.',
  },
  WAREHOUSE_CAPABILITIES_ALREADY_REVOKED: {
    titleAr: 'هذه القدرة مُبطلة بالفعل.',
    detailAr: null,
  },
  WAREHOUSE_CAPABILITIES_MATERIAL_DOMAIN_NOT_FOUND: {
    titleAr: 'لم يتم العثور على مجال المواد المحدّد.',
    detailAr: null,
  },
  WAREHOUSE_CAPABILITIES_MATERIAL_DOMAIN_INACTIVE: {
    titleAr: 'مجال المواد غير نشط.',
    detailAr: 'لا يمكن منح مجال مواد غير نشط لهذا المستودع.',
  },
  WAREHOUSE_CAPABILITIES_NOT_GRANTED: {
    titleAr: 'القدرة غير ممنوحة.',
    detailAr: null,
  },
  // NOTE: `WarehouseCapabilities.Forbidden` and
  // `WarehouseCapabilityOperations.Forbidden` are deliberately ABSENT. The
  // lvtk.2 owner ruling proved the [HasPermission] gate rejects an unauthorized
  // caller BEFORE any handler runs, so the 403 on these routes is the generic
  // `AUTHORIZATION_FORBIDDEN`; the capability-specific Forbidden codes are
  // unreachable on the wire and need no copy (whhu.16 withdrawal).
  WAREHOUSE_CAPABILITY_OPERATIONS_NOT_FOUND: {
    titleAr: 'لم يتم العثور على العملية المطلوبة داخل القدرة.',
    detailAr: null,
  },
  WAREHOUSE_CAPABILITY_OPERATIONS_OPERATION_NOT_GRANTED: {
    titleAr: 'إحدى العمليات غير مسموح بها في هذه القدرة.',
    detailAr: 'أزل العملية من التحديد، أو راجع قدرات المستودع.',
  },
  WAREHOUSE_CAPABILITY_OPERATIONS_ALREADY_GRANTED: {
    titleAr: 'هذه العملية ممنوحة بالفعل في القدرة.',
    detailAr: null,
  },
  WAREHOUSE_CAPABILITY_OPERATIONS_CAPABILITY_INACTIVE: {
    titleAr: 'يمكن تعديل القدرات النشطة فقط.',
    detailAr: null,
  },
  TRANSFER_POLICIES_CROSS_GOVERNORATE_BLOCKED: {
    titleAr: 'التحويل بين محافظتين مختلفتين ممنوع وفق السياسة.',
    detailAr: null,
  },
  TRANSFER_POLICIES_GOVERNORATE_REQUIRED: {
    titleAr: 'يجب تحديد رمز المحافظة لكلا الموقعين قبل تقييم سياسة التحويل.',
    detailAr: null,
  },
  WAREHOUSES_ORGANIZATIONAL_UNIT_INACTIVE: {
    titleAr: 'الوحدة التنظيمية المحدّدة غير نشطة.',
    detailAr: null,
  },
  WAREHOUSES_ORGANIZATIONAL_UNIT_IN_DIFFERENT_SITE: {
    titleAr: 'الوحدة التنظيمية المحدّدة لا تتبع الموقع المحدّد.',
    detailAr: null,
  },
  WAREHOUSES_CANNOT_HOLD_STOCK: {
    titleAr: 'لا يمكن لهذا المستودع الاحتفاظ بالمخزون.',
    detailAr: null,
  },
  SITES_GOVERNORATE_CODE_INVALID: {
    titleAr: 'رمز المحافظة غير صالح.',
    detailAr: null,
  },
  DOCUMENT_SEQUENCES_INVALID_DOCUMENT_TYPE: {
    titleAr: 'نوع المستند غير صالح.',
    detailAr: null,
  },
  DOCUMENT_SEQUENCES_REFERENCE_NUMBER_TOO_LONG: {
    titleAr: 'الرقم المرجعي أطول من الحد المسموح.',
    detailAr: null,
  },
  DOCUMENT_SEQUENCES_SITE_CODE_CONTAINS_SEPARATOR: {
    titleAr: 'رمز الموقع يحتوي على فاصل غير مسموح.',
    detailAr: null,
  },
  DOCUMENT_SEQUENCES_SITE_INACTIVE: {
    titleAr: 'الموقع المحدّد غير نشط.',
    detailAr: null,
  },
  // --- Opening balances. `AlreadyInitialized` is the recurring one: it fires
  // whenever a warehouse/material pair already has stock history.
  OPENING_DOCUMENTS_ALREADY_INITIALIZED: {
    titleAr: 'سبق تهيئة الرصيد الافتتاحي لهذا المستودع.',
    detailAr: 'استخدم مستند تسوية لتصحيح الرصيد.',
  },
  OPENING_DOCUMENTS_DUPLICATE_MATERIAL: {
    titleAr: 'لا يمكن تكرار نفس المادة في مستند الافتتاح.',
    detailAr: null,
  },
  OPENING_DOCUMENTS_CORRECTION_REQUIRES_ADJUSTMENT: {
    titleAr: 'تصحيح الرصيد الافتتاحي يتم عبر مستند تسوية.',
    detailAr: null,
  },
  // --- D-OPEN-02 warehouse initialization state. The backend normalizes every
  // domain code through `ApiResults.NormalizeErrorCode` before serializing it,
  // so these keys are UPPER_SNAKE even though the C# source reads as dotted
  // PascalCase (`OpeningDocuments.OpeningAsOfDateRequired`). Note that the
  // reversal guard is `ReversalBlockedByDownstream` in the C# source; the
  // `Opening` infix used elsewhere in the family is NOT part of this code.
  OPENING_DOCUMENTS_WAREHOUSE_ALREADY_INITIALIZED: {
    titleAr: 'سبق تهيئة هذا المستودع بالكامل.',
    detailAr: 'تُسجَّل التصحيحات عبر مستند تسوية.',
  },
  OPENING_DOCUMENTS_OPENING_AS_OF_DATE_REQUIRED: {
    titleAr: 'يجب تحديد تاريخ الرصيد الافتتاحي في سند الفتح.',
    detailAr: 'هذا التاريخ هو تاريخ القياس الفعلي للرصيد وليس تاريخ النشر.',
  },
  OPENING_DOCUMENTS_OPENING_CAPABILITY_NOT_GRANTED: {
    titleAr: 'المستودع لا يملك قدرة الفتح لهذه المادة.',
    detailAr: 'امنح قدرة الفتح لهذا المجال من إدارة المستودعات ثم أعد المحاولة.',
  },
  OPENING_DOCUMENTS_OPENING_QUANTITY_MUST_BE_POSITIVE: {
    titleAr: 'يجب أن تكون الكمية في كل بند افتتاحي أكبر من صفر.',
    detailAr: 'للمستودعات الفارغة استخدم تهيئة بدون حركة بدلاً من سند فتح فارغ.',
  },
  OPENING_DOCUMENTS_USE_ZERO_STOCK_INITIALIZATION: {
    titleAr: 'لا يمكن تهيئة مستودع فارغ عبر سند فتح فارغ.',
    detailAr: 'استخدم مسار تهيئة بدون حركة لهذا المستودع.',
  },
  OPENING_DOCUMENTS_REVERSAL_BLOCKED_BY_DOWNSTREAM: {
    titleAr: 'لا يمكن عكس سند الفتح لوجود حركات أو سجلات عهدة لاحقة مرتبطة به.',
    detailAr: 'أصدر مستند تسوية تعويضي بدلاً من عكس سند الفتح.',
  },
  WAREHOUSE_INITIALIZATION_ALREADY_REVERSED: {
    titleAr: 'سبق عكس تهيئة هذا المستودع ولا يمكن عكسها مرة أخرى.',
    detailAr: 'راجع سجل تهيئة المستودع قبل المتابعة.',
  },
  WAREHOUSE_DOCUMENTS_ROW_VERSION_MISMATCH: {
    titleAr: 'تغيرت البيانات من قبل مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_INVALID_TRANSITION: {
    titleAr: 'لا يمكن نقل المستند إلى هذه الحالة.',
    detailAr: 'حدّث الصفحة ثم أعد المحاولة.',
  },
  WAREHOUSE_DOCUMENTS_NOT_EDITABLE: {
    titleAr: 'لا يمكن تعديل المستند إلا في حالة المسودة.',
    detailAr: null,
  },
  // --- Document policy action-presentation codes (F-15). `GetPolicy` fills each
  // action's `reasonCode` (and each blocker's `code`) from the policy's own
  // vocabulary; these three bare codes are the common "the state or your
  // permissions do not allow this action" outcomes. `PolicyReasonAr` already
  // carries the matching Arabic on the wire, but a response without it (or a
  // future code the server stops spelling) must still resolve here — without
  // these entries the disabled-action reason list stayed empty even though the
  // server had said why.
  STATE_NOT_ALLOWED: {
    titleAr: 'حالة الوثيقة الحالية لا تسمح بهذا الإجراء.',
    detailAr: null,
  },
  STATE_OR_PERMISSION_NOT_ALLOWED: {
    titleAr: 'لا تُتيح حالة الوثيقة ولا صلاحياتك تنفيذ هذا الإجراء.',
    detailAr: null,
  },
  DOCUMENT_NOT_FOUND: {
    titleAr: 'الوثيقة غير موجودة ضمن نطاق صلاحيتك.',
    detailAr: null,
  },
  PERMISSION_DENIED: {
    titleAr: 'ليس لديك صلاحية تنفيذ هذا الإجراء على هذه الوثيقة.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_SIGNED_COPY_REQUIRED: {
    titleAr: 'يجب إرفاق النسخة الموقعة قبل الترحيل.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_PAPER_REFERENCE_REQUIRED: {
    titleAr: 'يجب إدخال رقم المستند الورقي وسنته قبل التقديم.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_LINES_REQUIRED: {
    titleAr: 'يجب إضافة بند واحد على الأقل قبل التقديم.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_ALREADY_REVERSED: {
    titleAr: 'سبق التراجع عن هذا المستند.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_NOT_ELIGIBLE_FOR_REVERSAL: {
    titleAr: 'لا يمكن التراجع عن هذا المستند في حالته الحالية.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_REVERSAL_LINE_MISMATCH: {
    titleAr: 'بنود سند التراجع لا تطابق بنود المستند الأصلي.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_REVERSAL_LINES_IMMUTABLE: {
    titleAr: 'بنود سند التراجع غير قابلة للتعديل.',
    detailAr: null,
  },
  WAREHOUSE_DOCUMENTS_RECEIVING_REVERSAL_BLOCKED_BY_DOWNSTREAM: {
    titleAr:
      'لا يمكن عكس سند الاستلام: توجد كميات صُرفت أو حُوّلت أو عُدّلت لاحقاً وتعتمد على هذا السند.',
    detailAr: 'صحّح الفرق عبر مستند تسوية تعويضي بدلاً من عكس سند الاستلام.',
  },
  DOCUMENT_ATTACHMENTS_SIGNED_ORIGINAL_ALREADY_EXISTS: {
    titleAr: 'يوجد بالفعل مرفق نسخة موقعة نشطة لهذا المستند.',
    detailAr: 'أرشف النسخة الموقعة الحالية ثم أعد المحاولة.',
  },
  DOCUMENT_ATTACHMENTS_ARCHIVED_CANNOT_BE_REMOVED: {
    titleAr: 'لا يمكن حذف نسخة موقعة مؤرشفة.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_ALREADY_ARCHIVED: {
    titleAr: 'المرفق مؤرشف مسبقاً.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_FILE_TOO_LARGE: {
    titleAr: 'حجم الملف يتجاوز الحد المسموح.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_FILE_EMPTY: {
    titleAr: 'الملف فارغ.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_MIME_TYPE_NOT_ALLOWED: {
    titleAr: 'نوع الملف غير مسموح.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_FILE_SIGNATURE_MISMATCH: {
    titleAr: 'محتوى الملف لا يطابق نوعه المعلن.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_MALWARE_SCAN_REJECTED: {
    titleAr: 'لم يجتز الملف الفحص الأمني.',
    detailAr: 'اختر ملفاً آخر ثم حاول مجدداً.',
  },
  DOCUMENT_ATTACHMENTS_MALWARE_SCAN_REQUIRED: {
    titleAr: 'المرفق غير متاح حتى يجتاز الفحص الأمني.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_MALWARE_SCANNER_UNAVAILABLE: {
    titleAr: 'خدمة الفحص الأمني غير متاحة مؤقتاً.',
    detailAr: 'حاول مجدداً بعد قليل.',
  },
  DOCUMENT_ATTACHMENTS_NOT_EDITABLE: {
    titleAr: 'لا يمكن إرفاق أو حذف المرفقات إلا في حالة المسودة.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_STORAGE_FAILURE: {
    titleAr: 'تعذر حفظ الملف.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_INVALID_REPLACEMENT: {
    titleAr: 'لا يمكن استبدال نسخة موقيعتها بنفسها.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_ONLY_SIGNED_ORIGINAL_CAN_BE_ARCHIVED: {
    titleAr: 'يمكن أرشفة النسخة الموقعة فقط.',
    detailAr: null,
  },
  CUSTODIES_NOT_ACTIVE: { titleAr: 'العهدة غير نشطة.', detailAr: null },
  CUSTODIES_ACTIVE_CUSTODY_EXISTS: {
    titleAr: 'توجد عهدة نشطة لهذه الوحدة بالفعل.',
    detailAr: null,
  },
  CUSTODIES_HOLDER_NOT_FOUND: { titleAr: 'لم يتم العثور على الجهة المحددة.', detailAr: null },
  CUSTODIES_HOLDER_INACTIVE: { titleAr: 'الجهة المحددة غير نشطة.', detailAr: null },
  CUSTODIES_NO_ACTIVE_CUSTODY: { titleAr: 'لا توجد عهدة نشطة لهذه الوحدة.', detailAr: null },
  // `CustodyErrors.CannotReverseChangedCustody`: a STATE conflict, not a stale
  // row — the custody moved on after the original operation, so reversing it is
  // refused. Naming another user's edit here would misattribute the cause.
  CUSTODIES_CANNOT_REVERSE_CHANGED_CUSTODY: {
    titleAr: 'تغيّرت حالة العهدة بعد العملية الأصلية، لذلك لا يمكن عكس السند.',
    detailAr: 'راجع حركة الأصل بعد هذا السند قبل طلب العكس.',
  },
  // `CounterpartErrors` (`Application/Abstractions/Recipients/ICounterpartResolver.cs`):
  // the counterpart lookup refuses an unusable HOLDER before any custody is
  // written, so these are the reasons a transfer or an assignment was refused.
  // Unmapped, they all degraded to the generic 400 wording, which told the
  // operator nothing about the pair they had to fix.
  COUNTERPARTS_TYPE_INVALID: {
    titleAr: 'نوع الجهة المحددة غير صالح.',
    detailAr: null,
  },
  COUNTERPARTS_NOT_FOUND: {
    titleAr: 'لم يتم العثور على الجهة المحددة.',
    detailAr: null,
  },
  COUNTERPARTS_INACTIVE: {
    titleAr: 'الجهة المحددة غير نشطة.',
    detailAr: null,
  },
  COUNTERPARTS_OUTSIDE_SCOPE: {
    titleAr: 'الجهة المحددة خارج نطاق صلاحيتك.',
    detailAr: null,
  },
  // The two halves of the custody-kind rule (`Domain/Custodies/Custody.cs`): a
  // Personal custody is held by an Employee, an Operational one by an
  // OrganizationalUnit, a Site or an External party.
  COUNTERPARTS_PERSONAL_REQUIRES_EMPLOYEE: {
    titleAr: 'العهدة الشخصية تتطلب جهة من نوع موظف.',
    detailAr: null,
  },
  COUNTERPARTS_OPERATIONAL_REQUIRES_NON_EMPLOYEE: {
    titleAr: 'العهدة التشغيلية تتطلب جهة من نوع وحدة تنظيمية أو موقع أو جهة خارجية.',
    detailAr: null,
  },
  // Domain not-found codes the backend emits verbatim as `<Aggregate>.NotFound`,
  // normalized to UPPER_SNAKE by `ApiResults.NormalizeErrorCode`. These replaced the
  // fabricated generic `RESOURCE_NOT_FOUND` that fixtures used to assert, so a 404
  // now names the entity that is actually missing instead of "some resource".
  AUDIT_LOGS_NOT_FOUND: { titleAr: 'لم يتم العثور على سجل التدقيق.', detailAr: null },
  // The audit READ path's own failures (`Domain/AuditLogs/AuditLogErrors.cs`):
  // an invalid filter is a 400, a missing permission or an active scope a 403.
  // Without these entries the screen showed the generic per-status wording,
  // which never named the audit log or the scope the caller lacks.
  AUDIT_LOGS_FILTER_INVALID: {
    titleAr: 'عوامل تصفية سجل التدقيق غير صالحة.',
    detailAr: 'راجع معرّف السجل ونطاق التاريخ ثم أعد المحاولة.',
  },
  AUDIT_LOGS_UNAUTHORIZED: {
    titleAr: 'لا تملك صلاحية عرض سجلات التدقيق.',
    detailAr: null,
  },
  AUDIT_LOGS_NO_SCOPE_ASSIGNED: {
    titleAr: 'ليس لديك نطاق صلاحية نشط لعرض سجلات التدقيق.',
    detailAr: 'تواصل مع مسؤول النظام لإسناد نطاق لك.',
  },
  ASSETS_NOT_FOUND: { titleAr: 'لم يتم العثور على الأصل.', detailAr: null },
  CUSTODIES_NOT_FOUND: { titleAr: 'لم يتم العثور على العهدة.', detailAr: null },
  // The custody-transfer endpoint answers 404 (NOT 403) for a custody outside
  // the caller's scope, and the code depends on the subject type. All three
  // must read as "not found / out of scope" and never as "unauthorized" —
  // a 403 here would tell the operator they lack a permission they may well
  // hold, while the real cause is that the row is not theirs to move.
  // The two keys below are the C# literals as written
  // (`TrackedMaterialUnitErrors.NotFound`, `DurableCustodyAllocationErrors.NotFound`):
  // those two files spell the code UPPER_SNAKE and without an `ERRORS` segment,
  // so the key is the literal, not the class name.
  TRACKED_MATERIAL_UNIT_NOT_FOUND: {
    titleAr: 'لم يتم العثور على الوحدة المتتبَّعة.',
    detailAr: null,
  },
  DURABLE_CUSTODY_ALLOCATION_NOT_FOUND: {
    titleAr: 'لم يتم العثور على تخصيص العهدة.',
    detailAr: null,
  },
  // `TransferInfoErrors.AssetLineNotSupported` (400): a Transfer document may
  // not carry an asset selection at all — individual asset transfer is
  // deferred to v2 (D-RAE-01).
  TRANSFER_INFOS_ASSET_LINE_NOT_SUPPORTED: {
    titleAr: 'سند التحويل لا يدعم اختيار الأصول.',
    detailAr: null,
  },
  // `DisposalErrors.SingleAssetRequired` (400): a disposal adjustment carries
  // exactly one asset-backed line (D-ADJ-01, rule R8).
  DISPOSALS_SINGLE_ASSET_REQUIRED: {
    titleAr: 'سند الإهلاك يتطلّب أصلاً واحداً بالضبط.',
    detailAr: null,
  },
  DOCUMENT_ATTACHMENTS_NOT_FOUND: {
    titleAr: 'لم يتم العثور على المرفق.',
    detailAr: null,
  },
  EXTERNAL_PARTIES_NOT_FOUND: { titleAr: 'لم يتم العثور على الجهة الخارجية.', detailAr: null },
  INVENTORY_BALANCES_NOT_FOUND: { titleAr: 'لم يتم العثور على رصيد المخزون.', detailAr: null },
  MATERIAL_CATEGORIES_NOT_FOUND: {
    titleAr: 'لم يتم العثور على تصنيف المادة.',
    detailAr: null,
  },
  MATERIAL_DOMAINS_NOT_FOUND: { titleAr: 'لم يتم العثور على مجال المادة.', detailAr: null },
  ORGANIZATIONS_NOT_FOUND: { titleAr: 'لم يتم العثور على الجهة.', detailAr: null },
  SITES_NOT_FOUND: { titleAr: 'لم يتم العثور على الموقع.', detailAr: null },
  WAREHOUSES_NOT_FOUND: { titleAr: 'لم يتم العثور على المستودع.', detailAr: null },
  INVENTORY_ADJUSTMENTS_ALREADY_EXISTS_FOR_COUNT: {
    titleAr: 'توجد سند تسوية مرتبط بهذه الجرد.',
    detailAr: null,
  },
  // `InventoryAdjustmentErrors.CountVarianceMismatch` — CountVariance drafts freeze their lines,
  // so a reason that is not the count line's variance reason would only surface as a 409 at
  // posting and could then never be fixed. Creation-time classification (missing / extra /
  // mismatched) is in the wire `details`; the copy must tell the user what to fix in each case.
  INVENTORY_ADJUSTMENTS_COUNT_VARIANCE_MISMATCH: {
    titleAr:
      'بنود سند التسوية لا تطابق فروقات الجرد: بنود ناقصة — أنشئ بنداً لكل فرق جرد بنفس الكمية؛ بنود زائدة — احذفها لأن الجرد لا يفرّق فيها؛ بنود مختلفة — صحّح الفرق وانسخ سبب فرق سطر الجرد كما ورد حرفياً.',
    detailAr: null,
  },
  INVENTORY_COUNTS_POSTING_BLOCKED: {
    titleAr: 'لا يمكن ترحيل سند التسوية حالياً.',
    detailAr: null,
  },
  INVENTORY_COUNTS_ACTUALS_INCOMPLETE: {
    titleAr: 'لم تكتمل الكميات الفعلية للجرد بعد.',
    detailAr: null,
  },
  INVENTORY_COUNTS_ANOTHER_COUNT_IN_PROGRESS: {
    titleAr: 'توجد جلسة جرد جارية بالفعل.',
    detailAr: null,
  },
  DISPOSALS_ALREADY_PENDING: { titleAr: 'توجد عملية إعدام معلّقة لهذا الأصل.', detailAr: null },
  DISPOSALS_ASSET_ALREADY_DISPOSED: { titleAr: 'الأصل مستبعد مسبقاً.', detailAr: null },
  DISPOSALS_ASSET_STATE_CHANGED: {
    titleAr: 'تغيّرت حالة الأصل. حدّث الصفحة ثم أعد المحاولة.',
    detailAr: null,
  },
  // `InventoryAdjustmentErrors.DisposalReversalNotAllowed` — a disposal document is terminal, so
  // its Reverse is refused both as a policy blocker and as the 409 the reverse command itself
  // returns (the command's message is English, so this entry is what speaks on that path). The
  // policy screen prefers the backend's own Arabic sentence; this covers every other rendering.
  DISPOSALS_REVERSAL_NOT_ALLOWED: {
    titleAr: 'سند الإعدام نهائي ولا يمكن عكسه.',
    detailAr: null,
  },
  DOCUMENT_LINE_ASSET_SELECTIONS_ASSET_NOT_IN_STOCK: {
    titleAr: 'أحد الأصول المختارة ليس في المخزون.',
    detailAr: null,
  },
  DOCUMENT_LINE_ASSET_SELECTIONS_COUNT_MISMATCH: {
    titleAr: 'عدد الأصول المختارة لا يطابق الكمية المدخلة.',
    detailAr: null,
  },
  DOCUMENT_LINE_ASSET_SELECTIONS_DUPLICATE: {
    titleAr: 'تم اختيار الأصل نفسه أكثر من مرة.',
    detailAr: null,
  },
}

const EXPORT: Readonly<Record<string, ArabicErrorCopy>> = {
  EXPORT_TIMEOUT: { titleAr: 'انتهى وقت تصدير التقرير.', detailAr: null },
  EXPORT_NO_FILE: { titleAr: 'لم يتم إرجاع ملف من عنوان التحميل.', detailAr: null },
}

/**
 * Domain-specific guidance for an organizational-unit 409 whose wire code is
 * NOT one of the mapped codes above (the status command can fail for a state
 * conflict the backend does not give a dedicated code). These are passed to
 * `reportApiError({ conflictGuidanceAr })`, which uses them ONLY when the code
 * lookup produced no `detailAr` — a mapped code always keeps its own approved
 * text. The shared fallback in `api-error.ts` therefore still applies to every
 * other 409 in the application; this guidance is scoped to these mutations.
 *
 * The two directions speak about DIFFERENT conflicts: deactivation is blocked
 * by live references (employees / active descendants), reactivation by a parent
 * that is still inactive or a code another active unit now owns.
 */
export const DEACTIVATE_ORGANIZATIONAL_UNIT_CONFLICT_GUIDANCE_AR =
  'تعذّر تعطيل الوحدة. تأكد من عدم وجود موظفين مرتبطين بها أو وحدات تابعة نشطة، ثم أعد المحاولة.'
export const REACTIVATE_ORGANIZATIONAL_UNIT_CONFLICT_GUIDANCE_AR =
  'تعذّر تنشيط الوحدة. تأكد من أن الوحدة الأم نشطة وأن رمز الوحدة غير مستخدم من وحدة نشطة أخرى، ثم أعد المحاولة.'
export const ORGANIZATIONAL_UNIT_CONFLICT_GUIDANCE_AR =
  'تعارض في بيانات الوحدة التنظيمية. راجع الرمز والوحدة الأم ثم أعد المحاولة.'

const ALL: Readonly<Record<string, ArabicErrorCopy>> = { ...REQUEST, ...AUTH, ...DOMAIN, ...EXPORT }

/** Arabic copy for a normalized wire code, or null when the code is unmapped. */
export function arabicCopyForCode(code: string | null): ArabicErrorCopy | null {
  if (code === null) {
    return null
  }
  return ALL[code] ?? null
}

/** Every code this module can speak, for the drift guard. */
export const KNOWN_ERROR_CODES: readonly string[] = Object.keys(ALL).sort()
