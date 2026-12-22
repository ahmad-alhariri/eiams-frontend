import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import {
  getAuditActionDisplay,
  toAuditErrorSentence,
  toAuditRowAccessibleName,
} from '@/modules/audit/types/audit-display'
import { auditRangeError } from '@/modules/audit/types/audit.types'
import { useAuditLogsQuery } from '@/modules/audit/hooks/use-audit-queries'
import { AuditDetail } from '@/modules/audit/components/audit-detail'
import type { ListAuditLogsQuery } from '@/modules/audit/types/audit.types'
import type { AuditLogHeader } from '@/modules/audit/types/audit.api-types'
import { ErrorState } from '@/shared/feedback/error-state'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { normalizeApiError } from '@/shared/services/api-error'
import { Button } from '@/shared/ui/button'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { DatePicker } from '@/shared/ui/date-picker'
import { Input } from '@/shared/ui/input'
import { pageRows } from '@/shared/utils/table-data'
import { endOfLocalDayIso, startOfLocalDayIso } from '@/shared/utils/date-range'
import { formatDateTime, formatUuid } from '@/shared/utils/format'
import { isUuidLike } from '@/shared/utils/uuid'

const auditColumnHelper = createColumnHelper<typeof dataTableFeatures, AuditLogHeader>()

type FilterFieldProps = {
  children: ReactNode
  label: string
  /** Inline Arabic error shown under the control (the repo's field-error style). */
  error?: { id: string; messageAr: string } | undefined
}

function FilterField({ children, label, error }: FilterFieldProps) {
  return (
    <div className="flex min-w-44 flex-col gap-2 text-sm font-medium text-foreground">
      <span>{label}</span>
      {children}
      {error ? (
        <p id={error.id} role="alert" className="text-sm font-medium text-destructive">
          {error.messageAr}
        </p>
      ) : null}
    </div>
  )
}

const ENTITY_ID_INVALID_MESSAGE_AR = 'أدخل معرّف السجل كاملًا بصيغة UUID (8-4-4-4-12) غير فارغ.'

/**
 * `entityType` must be a member of the server's `KnownAuditEntityTypes`
 * (`AuditLogQuerySupport.AreGlobalFiltersValid`), but the frontend has no
 * canonical mirror of that list and must not invent one: a guessed list would
 * hide valid new server types. The value is therefore debounced and sent
 * trimmed, and a server 400 is reported on the field.
 */
const ENTITY_TYPE_DEBOUNCE_MS = 400
const ENTITY_TYPE_INVALID_MESSAGE_AR =
  'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.'

const AUDIT_LOG_ID_INVALID_MESSAGE_AR =
  'معرّف سجل التدقيق في الرابط غير صالح. استخدم معرّفًا بصيغة UUID (8-4-4-4-12) غير فارغ.'

/** The .NET `Guid.Empty` names no row, so it is never requested or filtered by. */
const EMPTY_UUID = '00000000-0000-0000-0000-000000000000'

/** True when the id can address a row: UUID-shaped and not the empty Guid. */
function isUsableRecordId(value: string): boolean {
  return isUuidLike(value) && value.trim().toLowerCase() !== EMPTY_UUID
}

function toAuditDetailLocation(auditLogId: string): string {
  return `${ROUTE_PATHS.audit}?auditLogId=${encodeURIComponent(auditLogId)}`
}

type AuditLogExplorerPageImplProps = {
  /** Trimmed `?entityType=` handed over by a link: the list's INITIAL filter. */
  initialEntityType: string
  /** Trimmed `?entityId=` handed over by a link: seeded and validated as typed input. */
  initialEntityId: string
}

/**
 * Immutable, server-paginated audit header explorer. The server owns the
 * chronology, filters, redaction policy, and every displayed audit fact.
 * The future detail surface consumes the linked auditLogId without this page
 * fetching or constructing any field diff itself.
 */
function AuditLogExplorerPageImpl({
  initialEntityType,
  initialEntityId,
}: AuditLogExplorerPageImplProps) {
  const { page: currentPage, pageSize, setPage, setPageSize } = useServerPagination()
  const [search, setSearch] = useState('')
  // A filter handed over in the link seeds BOTH the field and the applied
  // value, so the very first list read is the target-filtered one — the
  // unfiltered list is never requested or shown on the way. It is only the
  // initial context: the fields stay editable and clearable.
  const [entityType, setEntityType] = useState(initialEntityType)
  // The value the list is actually filtered by: `entityType` settles into it
  // after the debounce window, and clearing the field applies immediately.
  const [appliedEntityType, setAppliedEntityType] = useState(initialEntityType)
  const [entityId, setEntityId] = useState(initialEntityId)
  const [dateFrom, setDateFrom] = useState<Date | undefined>()
  const [dateTo, setDateTo] = useState<Date | undefined>()
  const [pickerResetKey, setPickerResetKey] = useState(0)
  const rangeErrorId = useId()
  const entityIdErrorId = useId()
  const entityTypeErrorId = useId()

  /**
   * The server refuses a range that is half filled, inverted or longer than
   * 366 days (`DateRangeLimits.IsValid`) with a 400 the list cannot explain,
   * so the pair is checked here first and a broken range is never sent.
   */
  const rangeError = useMemo(
    () => auditRangeError({ from: dateFrom, to: dateTo }),
    [dateFrom, dateTo],
  )

  /**
   * `entityId` binds to a .NET `Guid?` (`GetAuditLogsController.cs:15`), so a
   * half-typed or free-text value would be answered with a 400. The canonical
   * 8-4-4-4-12 shape is accepted regardless of version/variant bits, because
   * a .NET `Guid` is any 128-bit value (`isUuidLike`); the value is trimmed
   * before it is sent. The empty Guid is UUID-shaped but names no record and is
   * refused by the server, so it is rejected here exactly like a malformed id
   * (never sent, and never blamed on another filter). While the field holds
   * something that is not a full identifier the list read is HELD: nothing is
   * sent, and the unfiltered rows are not shown as if they matched the typed id.
   */
  const trimmedEntityId = entityId.trim()
  const entityIdIsInvalid = trimmedEntityId !== '' && !isUsableRecordId(trimmedEntityId)
  const entityIdError = entityIdIsInvalid
    ? { id: entityIdErrorId, messageAr: ENTITY_ID_INVALID_MESSAGE_AR }
    : undefined

  /**
   * Settles the entity type after the user stops typing, then returns to the
   * first page in the SAME update so the new filter is never requested with
   * the old page. While it is unsettled the list is held: a half-typed value
   * is neither sent (every partial value would answer 400) nor shown as if
   * the previous rows matched it.
   */
  useEffect(() => {
    const nextEntityType = entityType.trim()
    if (nextEntityType === appliedEntityType) {
      return
    }
    const handle = window.setTimeout(() => {
      setAppliedEntityType(nextEntityType)
      setPage(1)
    }, ENTITY_TYPE_DEBOUNCE_MS)
    return () => window.clearTimeout(handle)
  }, [appliedEntityType, entityType, setPage])

  const entityTypePending = entityType.trim() !== appliedEntityType

  // The server's range is half-open `[fromUtc, toUtc)`, so the picked upper
  // day must be sent as its local END (`23:59:59.999`); its midnight would
  // silently exclude the whole chosen day.
  const dateFromIso = startOfLocalDayIso(dateFrom)
  const dateToIso = endOfLocalDayIso(dateTo)
  const query = useMemo<ListAuditLogsQuery>(
    () => ({
      // The wire page is ONE-based (`PaginationQueryParameters.Page`), and the
      // date range is `fromUtc` / `toUtc` (`GetAuditLogsRequest.FromUtc`).
      page: currentPage,
      pageSize,
      // The server refuses a search whose trimmed length is zero
      // (`AreGlobalFiltersValid`); the raw text stays in the input.
      ...(search.trim() === '' ? {} : { search }),
      ...(appliedEntityType === '' ? {} : { entityType: appliedEntityType }),
      ...(trimmedEntityId === '' || entityIdIsInvalid ? {} : { entityId: trimmedEntityId }),
      ...(rangeError !== null || dateFromIso === undefined ? {} : { fromUtc: dateFromIso }),
      ...(rangeError !== null || dateToIso === undefined ? {} : { toUtc: dateToIso }),
    }),
    [
      appliedEntityType,
      currentPage,
      dateFromIso,
      dateToIso,
      entityIdIsInvalid,
      pageSize,
      rangeError,
      search,
      trimmedEntityId,
    ],
  )
  const auditLogsQuery = useAuditLogsQuery(query, { enabled: !entityIdIsInvalid })

  /**
   * The list endpoint answers 400 for a filter it cannot bind, and for an
   * unknown `entityType` the REAL code is `VALIDATION_GENERAL`, not the domain
   * `AUDIT_LOGS_FILTER_INVALID`: `GetAuditLogsQueryValidator` (the EntityType
   * rule) runs in the ValidationDecorator BEFORE the handler's
   * `AreGlobalFiltersValid`, and a validation failure is wrapped as a
   * `ValidationError` (`Validation.General` → `VALIDATION_GENERAL`) carrying
   * its failures under `details.errors`, each with the FluentValidation
   * `PropertyName` in `field` (`EntityType`). That field entry is the evidence
   * that pins the failure to `entityType`; a generic code that names no field,
   * or another field, stays on the table alert. `entityId`, the date range and
   * a whitespace-only search are checked before sending, so the domain
   * `AUDIT_LOGS_FILTER_INVALID` (which names no field) keeps its existing
   * attribution while the search is within the server's limit. The table shows
   * no rows for either, because `useAuditLogsQuery` drops the previous
   * placeholder on a filter change.
   */
  const listError = auditLogsQuery.isError ? normalizeApiError(auditLogsQuery.error) : null
  const entityTypeNamedByServer =
    listError?.code === 'VALIDATION_GENERAL' &&
    listError.fieldErrors.some((fieldError) => fieldError.field === 'entityType')
  const entityTypeError =
    !entityTypePending &&
    appliedEntityType !== '' &&
    listError?.status === 400 &&
    (entityTypeNamedByServer ||
      (listError.code === 'AUDIT_LOGS_FILTER_INVALID' && search.trim().length <= 200))
      ? { id: entityTypeErrorId, messageAr: ENTITY_TYPE_INVALID_MESSAGE_AR }
      : undefined

  const resetPage = useCallback(() => setPage(1), [setPage])
  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setSearch(nextSearch)
      resetPage()
    },
    [resetPage],
  )
  // Page reset happens with the debounced value, not on every keystroke.
  const handleEntityTypeChange = useCallback((value: string) => {
    setEntityType(value)
  }, [])
  const handleEntityIdChange = useCallback(
    (value: string) => {
      setEntityId(value)
      resetPage()
    },
    [resetPage],
  )
  const handleDateFromChange = useCallback(
    (date: Date | undefined) => {
      setDateFrom(date)
      resetPage()
    },
    [resetPage],
  )
  const handleDateToChange = useCallback(
    (date: Date | undefined) => {
      setDateTo(date)
      resetPage()
    },
    [resetPage],
  )
  const clearFilters = useCallback(() => {
    setSearch('')
    setEntityType('')
    // Apply the cleared type at once: waiting for the debounce would send the
    // old filter once more with the other cleared filters.
    setAppliedEntityType('')
    setEntityId('')
    setDateFrom(undefined)
    setDateTo(undefined)
    setPickerResetKey((key) => key + 1)
    resetPage()
  }, [resetPage])

  const columns = useMemo(
    () =>
      auditColumnHelper.columns([
        auditColumnHelper.accessor('createdAtUtc', {
          id: 'createdAtUtc',
          header: 'تاريخ الإنشاء',
          enableSorting: false,
          cell: ({ getValue, row }) => (
            <Link
              to={toAuditDetailLocation(row.original.id)}
              aria-label={toAuditRowAccessibleName(row.original)}
              className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              <span dir="rtl">{formatDateTime(getValue())}</span>
            </Link>
          ),
        }),
        auditColumnHelper.accessor('action', {
          id: 'action',
          header: 'الإجراء',
          enableSorting: false,
          cell: ({ getValue, row }) => {
            const action = getAuditActionDisplay(getValue(), row.original.actionDisplayAr)
            return action.isKnown ? (
              <span>{action.text}</span>
            ) : (
              <code dir="ltr" className="text-xs font-medium text-muted-foreground">
                {action.text}
              </code>
            )
          },
        }),
        auditColumnHelper.accessor('entityId', {
          id: 'entityId',
          header: 'السجل المتأثر',
          enableSorting: false,
          cell: ({ getValue }) => <span dir="ltr">{formatUuid(getValue())}</span>,
        }),
        auditColumnHelper.accessor('entityType', {
          id: 'entityType',
          header: 'نوع السجل',
          enableSorting: false,
          cell: ({ getValue }) => (
            <code dir="ltr" className="text-xs font-medium text-muted-foreground">
              {getValue()}
            </code>
          ),
        }),
        auditColumnHelper.accessor('userId', {
          id: 'userId',
          header: 'بواسطة',
          enableSorting: false,
          cell: ({ getValue }) => {
            const userId = getValue()
            return userId === null ? <span>—</span> : <span dir="ltr">{formatUuid(userId)}</span>
          },
        }),
        auditColumnHelper.accessor('commandName', {
          id: 'commandName',
          header: 'الأمر المنفَّذ',
          enableSorting: false,
          cell: ({ getValue }) => {
            const commandName = getValue()
            return commandName === null ? (
              <span>—</span>
            ) : (
              <code dir="ltr" className="text-xs font-medium text-muted-foreground">
                {commandName}
              </code>
            )
          },
        }),
      ]),
    [],
  )

  const page = auditLogsQuery.data
  // While a filter is unsettled the table gets no rows at all — not the
  // previous list dressed up as matches. Its empty state explains the pause;
  // the inline field error (if any) names the fix.
  const heldEmptyState = entityIdIsInvalid
    ? {
        title: 'معرّف السجل غير مكتمل',
        description:
          'لم تُطبَّق التصفية بعد؛ أكمل معرّف السجل بصيغة UUID صحيحة لعرض العمليات المطابقة.',
      }
    : entityTypePending
      ? {
          title: 'جارٍ تطبيق تصفية نوع السجل',
          description: 'تُعرض النتائج بعد توقف الكتابة، حتى لا تظهر صفوف لا تطابق القيمة المدخلة.',
        }
      : undefined

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="سجل التدقيق"
        subtitle="سجل للقراءة فقط؛ يرتبه الخادم زمنياً ويطبق النطاق والصلاحيات وسياسة حجب القيم قبل وصولها إلى المتصفح."
        toolbar={
          <div className="grid w-full gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <FilterField label="نوع السجل" error={entityTypeError}>
              <Input
                value={entityType}
                onChange={(event) => handleEntityTypeChange(event.currentTarget.value)}
                placeholder="مثال: WarehouseDocument"
                aria-label="تصفية حسب نوع السجل"
                {...(entityTypeError
                  ? { 'aria-invalid': true, 'aria-describedby': entityTypeError.id }
                  : {})}
                dir="ltr"
              />
            </FilterField>
            <FilterField label="معرّف السجل" error={entityIdError}>
              <Input
                value={entityId}
                onChange={(event) => handleEntityIdChange(event.currentTarget.value)}
                placeholder="UUID"
                aria-label="تصفية حسب معرّف السجل"
                {...(entityIdError
                  ? { 'aria-invalid': true, 'aria-describedby': entityIdError.id }
                  : {})}
                dir="ltr"
              />
            </FilterField>
            <FilterField
              label="من تاريخ الإنشاء"
              error={
                rangeError?.field === 'from'
                  ? { id: rangeErrorId, messageAr: rangeError.messageAr }
                  : undefined
              }
            >
              <DatePicker
                key={`date-from-${pickerResetKey}`}
                ariaLabel="من تاريخ الإنشاء"
                {...(rangeError?.field === 'from'
                  ? { 'aria-invalid': true, 'aria-describedby': rangeErrorId }
                  : {})}
                onChange={handleDateFromChange}
              />
            </FilterField>
            <FilterField
              label="إلى تاريخ الإنشاء"
              error={
                rangeError?.field === 'to'
                  ? { id: rangeErrorId, messageAr: rangeError.messageAr }
                  : undefined
              }
            >
              <DatePicker
                key={`date-to-${pickerResetKey}`}
                ariaLabel="إلى تاريخ الإنشاء"
                {...(rangeError?.field === 'to'
                  ? { 'aria-invalid': true, 'aria-describedby': rangeErrorId }
                  : {})}
                onChange={handleDateToChange}
              />
            </FilterField>
            <div className="flex items-end">
              <Button type="button" variant="outline" onClick={clearFilters}>
                مسح عوامل التصفية
              </Button>
            </div>
          </div>
        }
      />

      <ContentCard
        title="عمليات التدقيق"
        description="يُطبَّق البحث على نص الإجراء أو نوع السجل أو الأمر أو معرّف الطلب، ولا توجد أعمدة فرز لأن التسلسل الزمني دليل تدقيق يملكه الخادم."
      >
        <DataTableServer
          columns={columns}
          data={heldEmptyState ? null : pageRows(page, auditLogsQuery.isError)}
          isLoading={heldEmptyState ? false : auditLogsQuery.isLoading}
          isFetching={heldEmptyState ? false : auditLogsQuery.isFetching}
          isError={heldEmptyState ? false : auditLogsQuery.isError}
          onRetry={() => void auditLogsQuery.refetch()}
          errorTitle="تعذّر تحميل سجل التدقيق"
          // FQ18 F-03: the shared AUDIT_LOGS_* copy was defined but never
          // rendered here. `listError` already carries the approved Arabic for
          // the server's code (and the generic per-status fallback when the
          // code is unmapped); joining title and detail shows all of it while
          // the page heading stays the audit-specific one. The entity-type
          // inline attribution above is decided from the same error and is
          // unchanged.
          errorMessage={
            listError === null
              ? 'تعذّر جلب عمليات التدقيق من الخادم. تحقق من الاتصال ثم أعد المحاولة.'
              : toAuditErrorSentence(listError)
          }
          emptyTitle={heldEmptyState?.title ?? 'لا توجد عمليات تدقيق'}
          emptyDescription={
            heldEmptyState?.description ??
            'لم يتم العثور على عمليات تطابق عوامل التصفية الحالية ضمن نطاق العمل.'
          }
          page={currentPage}
          pageSize={pageSize}
          totalCount={heldEmptyState ? undefined : page?.totalItems}
          totalPages={heldEmptyState ? 1 : Math.max(page?.totalPages ?? 1, 1)}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          searchPlaceholder="ابحث في الإجراء أو نوع السجل أو الأمر..."
        />
      </ContentCard>
    </div>
  )
}

/** Inline explanation for a `?auditLogId=` that cannot address a row; no read is sent. */
function InvalidAuditLogId({ onBack }: { onBack: () => void }) {
  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="تفاصيل سجل التدقيق"
        subtitle="عملية تدقيق واحدة وفروق حقولها للقراءة فقط."
      />
      <ErrorState
        title="معرّف سجل التدقيق غير صالح"
        description={AUDIT_LOG_ID_INVALID_MESSAGE_AR}
        action={
          <Button type="button" variant="outline" onClick={onBack}>
            العودة إلى السجل
          </Button>
        }
      />
    </div>
  )
}

export default function AuditLogExplorerPage() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  // `?auditLogId=` (present but blank) means "no detail requested". Read as
  // absent so the detail query stays disabled instead of requesting
  // `GET /audit-logs/` and rendering a not-found error for a parameter the user
  // never filled in.
  const requestedAuditLogId = searchParams.get('auditLogId')?.trim()
  const auditLogId = requestedAuditLogId ? requestedAuditLogId : undefined

  // A link into the explorer can carry its target as initial filter context
  // (`?entityType=Asset&entityId=…`). These two values seed the SAME scoped
  // list state the filter fields use; nothing new is queried or guessed here.
  const requestedEntityType = searchParams.get('entityType')?.trim() ?? ''
  const requestedEntityId = searchParams.get('entityId')?.trim() ?? ''

  // `{auditLogId:guid}` only binds a Guid, and the empty Guid names no row:
  // forwarding arbitrary text requested a route that does not exist.
  if (auditLogId !== undefined && !isUsableRecordId(auditLogId)) {
    return <InvalidAuditLogId onBack={() => navigate(ROUTE_PATHS.audit)} />
  }

  if (auditLogId !== undefined) {
    return <AuditDetail auditLogId={auditLogId} onBack={() => navigate(ROUTE_PATHS.audit)} />
  }

  return (
    <AuditLogExplorerPageImpl
      // The URL is initial context, so a DIFFERENT link while already on this
      // route (same route, new query) must seed a fresh explorer rather than
      // leave the previous link's filters on screen. Same-URL edits and
      // clears keep the key and therefore keep the user's live filter state.
      key={JSON.stringify([requestedEntityType, requestedEntityId])}
      initialEntityType={requestedEntityType}
      initialEntityId={requestedEntityId}
    />
  )
}
