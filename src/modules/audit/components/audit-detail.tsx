import { IconArrowRight, IconCheck, IconCopy, IconInfoCircle } from '@tabler/icons-react'
import { useState } from 'react'

import {
  getAuditActionDisplay,
  toAuditEntryDisplay,
  toAuditErrorSentence,
} from '@/modules/audit/types/audit-display'
import { useAuditLogQuery } from '@/modules/audit/hooks/use-audit-queries'
import type { AuditLogDetail, AuditLogEntry } from '@/modules/audit/types/audit.api-types'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { PageHeader } from '@/shared/layout/page-header'
import { normalizeApiError } from '@/shared/services/api-error'
import { Button } from '@/shared/ui/button'
import { formatDateTime } from '@/shared/utils/format'

/**
 * Immutable, read-only field diff for one audit operation. The server owns the
 * redaction projection; `toAuditEntryDisplay` already swaps old/new values for
 * the fixed placeholder when `isRedacted` is true, so this view never re-inspects
 * raw values for redacted entries (D-AUD-02).
 */
function AuditDiffList({ entries }: { entries: readonly AuditLogEntry[] }) {
  if (entries.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        لا توجد حقول متغيّرة مسجّلة لعملية التدقيق هذه.
      </p>
    )
  }

  return (
    <dl className="grid gap-3">
      {entries.map((entry) => {
        const display = toAuditEntryDisplay(entry)
        return (
          <div
            key={display.entryId}
            className="grid grid-cols-1 gap-1 rounded-lg border border-border bg-card p-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center sm:gap-3"
          >
            <div className="min-w-0">
              <dt className="text-xs font-medium text-muted-foreground">الحقل</dt>
              <dd className="truncate font-medium text-foreground" dir="ltr">
                {display.field.text}
              </dd>
            </div>
            <div aria-hidden className="hidden text-muted-foreground sm:block">
              ←
            </div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">القيمة السابقة</dt>
                <dd
                  className="truncate text-foreground"
                  dir="ltr"
                  title={display.oldValue ?? undefined}
                >
                  {display.oldValue ?? '—'}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">القيمة الجديدة</dt>
                <dd
                  className="truncate text-foreground"
                  dir="ltr"
                  title={display.newValue ?? undefined}
                >
                  {display.newValue ?? '—'}
                </dd>
              </div>
            </div>
            {display.redacted ? (
              <div className="sm:col-span-3">
                <p className="flex items-center gap-1.5 text-xs text-warning">
                  <IconInfoCircle aria-hidden className="size-3.5 shrink-0" />
                  {display.redactionReasonAr ?? 'القيمة محجوبة وفق سياسة التدقيق.'}
                </p>
              </div>
            ) : null}
          </div>
        )
      })}
    </dl>
  )
}

/**
 * The Arabic sentence shown when the server gives no summary reason code.
 *
 * Same convention as `DEFAULT_REDACTION_REASON_AR` for entries: a fixed
 * Arabic sentence rather than an empty gap.
 */
const DEFAULT_SUMMARY_REDACTION_REASON_AR = 'الملخص محجوب وفق سياسة التدقيق.'

/** Arabic explanation per server summary redaction code. */
const SUMMARY_REDACTION_REASONS_AR: Readonly<Record<string, string>> = {
  SENSITIVE_SUMMARY: 'الملخص محجوب لاحتوائه على بيانات حساسة.',
}

function getSummaryRedactionReasonAr(reason: string | null): string {
  if (reason === null) {
    return DEFAULT_SUMMARY_REDACTION_REASON_AR
  }
  // Indexing alone also reads inherited keys (`constructor`, `toString`, ...),
  // which are not server reasons: only own keys of the table are translated.
  const knownReason = Object.hasOwn(SUMMARY_REDACTION_REASONS_AR, reason)
    ? SUMMARY_REDACTION_REASONS_AR[reason]
    : undefined
  return knownReason ?? DEFAULT_SUMMARY_REDACTION_REASON_AR
}

interface SummaryField {
  readonly key: string
  readonly value: unknown
}

/**
 * Reads the server summary as a JSON object when it is one.
 *
 * The summary is stored as free text: the audit interceptor writes a JSON
 * object, but plain-text summaries exist too. A non-object (or invalid JSON)
 * returns null so the caller shows the text as-is instead of pretending to a
 * structure the server did not send.
 */
function parseSummaryFields(summary: string): readonly SummaryField[] | null {
  try {
    const parsed: unknown = JSON.parse(summary)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return Object.entries(parsed).map(([key, value]) => ({ key, value }))
    }
  } catch {
    // Not JSON: a plain-text summary is rendered verbatim below.
  }
  return null
}

/** One summary value: text stays text, nested JSON is shown as indented JSON. */
function SummaryFieldValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') {
    return <span className="text-muted-foreground">—</span>
  }
  if (typeof value === 'string') {
    return <span className="break-words">{value}</span>
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span dir="ltr">{String(value)}</span>
  }
  return (
    <code dir="ltr" className="block whitespace-pre-wrap break-all text-xs">
      {JSON.stringify(value, null, 2)}
    </code>
  )
}

/**
 * Operation summary in an Arabic-labelled presentation.
 *
 * The server owns redaction: when `isSummaryRedacted` is true the summary is
 * already withheld (and null), so this view shows the Arabic reason sentence
 * and never the raw summary or the raw reason code. A JSON summary is shown as
 * key/value rows (keys are server data, kept in LTR code style); anything else
 * is shown verbatim as text.
 */
function AuditSummary({ auditLog }: { auditLog: AuditLogDetail }) {
  if (auditLog.isSummaryRedacted) {
    return (
      <div className="sm:col-span-2">
        <DetailField label="ملخص العملية">
          <p className="flex items-center gap-1.5 text-sm text-warning">
            <IconInfoCircle aria-hidden className="size-4 shrink-0" />
            {getSummaryRedactionReasonAr(auditLog.summaryRedactionReason)}
          </p>
        </DetailField>
      </div>
    )
  }

  const summary = auditLog.summary
  if (summary === null || summary.trim() === '') {
    return null
  }

  const fields = parseSummaryFields(summary)

  return (
    <div className="sm:col-span-2">
      <DetailField label="ملخص العملية">
        {fields === null ? (
          <p className="whitespace-pre-wrap break-words">{summary}</p>
        ) : (
          <dl className="grid gap-2">
            {fields.map((field) => (
              <div
                key={field.key}
                className="grid grid-cols-1 gap-1 rounded-md border border-border bg-card p-2 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] sm:items-center sm:gap-3"
              >
                <dt className="min-w-0">
                  <code dir="ltr" className="break-all text-xs font-medium text-muted-foreground">
                    {field.key}
                  </code>
                </dt>
                <dd className="min-w-0 text-sm text-foreground">
                  <SummaryFieldValue value={field.value} />
                </dd>
              </div>
            ))}
          </dl>
        )}
      </DetailField>
    </div>
  )
}

/**
 * A server identifier shown IN FULL with a copy affordance.
 *
 * The explorer shortens ids for its dense table, but on the detail surface the
 * whole value is the point: it is what an operator pastes into a support
 * ticket or a correlation query. The full value is already the same identifier
 * the row carried (nothing new is exposed); it is rendered LTR with a `title`
 * so a long id stays readable, and the copy button has an explicit Arabic
 * accessible name rather than relying on its icon.
 */
function CopyableId({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)

  async function copyValue() {
    const clipboard = navigator.clipboard
    if (!clipboard) {
      return
    }
    try {
      await clipboard.writeText(value)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span dir="ltr" title={value} className="break-all font-mono text-sm">
        {value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={`نسخ ${label}`}
        title={`نسخ ${label}`}
        onClick={() => void copyValue()}
      >
        {copied ? <IconCheck aria-hidden /> : <IconCopy aria-hidden />}
      </Button>
      {copied ? (
        <span role="status" className="text-xs text-muted-foreground">
          تم النسخ
        </span>
      ) : null}
    </span>
  )
}

function AuditDetailBody({ auditLog }: { auditLog: AuditLogDetail }) {
  const action = getAuditActionDisplay(auditLog.action, auditLog.actionDisplayAr)
  return (
    <div className="grid gap-6">
      <ContentCard title="بيانات عملية التدقيق" description="سجل للقراءة فقط يرتبه الخادم.">
        <div className="grid gap-4 sm:grid-cols-2">
          <DetailField label="الإجراء">
            {action.isKnown ? action.text : <code dir="ltr">{action.text}</code>}
          </DetailField>
          <DetailField label="السجل المتأثر">
            <CopyableId label="معرّف السجل" value={auditLog.entityId} />
          </DetailField>
          <DetailField label="نوع السجل">
            <code dir="ltr" className="text-xs font-medium text-muted-foreground">
              {auditLog.entityType}
            </code>
          </DetailField>
          <div className="hidden sm:block" />
          <DetailField label="تاريخ الإنشاء">
            <span dir="ltr">{formatDateTime(auditLog.createdAtUtc)}</span>
          </DetailField>
          <DetailField label="بواسطة">
            {auditLog.userId === null ? (
              <span>—</span>
            ) : (
              <CopyableId label="معرّف المستخدم" value={auditLog.userId} />
            )}
          </DetailField>
          <AuditSummary auditLog={auditLog} />
          {auditLog.commandName ? (
            <DetailField label="الأمر المنفَّذ">
              <code dir="ltr" className="text-xs font-medium text-muted-foreground">
                {auditLog.commandName}
              </code>
            </DetailField>
          ) : null}
          {auditLog.requestId ? (
            <DetailField label="معرّف الطلب">
              <span dir="ltr">{auditLog.requestId}</span>
            </DetailField>
          ) : null}
          {auditLog.ipAddress ? (
            <DetailField label="عنوان IP">
              <span dir="ltr">{auditLog.ipAddress}</span>
            </DetailField>
          ) : null}
        </div>
      </ContentCard>

      <ContentCard
        title="مقارنة الحقول"
        description="القيم قبل التغيير وبعده كما سجّلها الخادم. القيم المحجوبة تظهر كقيمة ثابتة دون كشف محتواها."
      >
        <AuditDiffList entries={auditLog.entries} />
      </ContentCard>
    </div>
  )
}

/**
 * Renders one immutable audit operation and its server-redacted field diff.
 * Reads the auditLogId passed by the explorer; the route itself stays on
 * `/audit` with a query param so the list and detail share one surface.
 */
export function AuditDetail({ auditLogId, onBack }: { auditLogId: string; onBack?: () => void }) {
  const auditLogQuery = useAuditLogQuery(auditLogId)
  // FQ18 F-03: the shared AUDIT_LOGS_* copy was defined but never rendered on
  // this surface. The normalizer resolves the server's code to approved Arabic
  // (and to the generic per-status wording when the code is unmapped).
  const detailError = auditLogQuery.isError ? normalizeApiError(auditLogQuery.error) : null

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="تفاصيل سجل التدقيق"
        subtitle="عملية تدقيق واحدة وفروق حقولها للقراءة فقط."
        toolbar={
          onBack ? (
            <Button type="button" variant="outline" onClick={onBack}>
              <IconArrowRight aria-hidden data-icon="inline-start" />
              العودة إلى السجل
            </Button>
          ) : null
        }
      />

      {auditLogQuery.isLoading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : auditLogQuery.isError ? (
        <ErrorState
          title="تعذّر تحميل تفاصيل سجل التدقيق"
          description={
            detailError === null
              ? 'تعذّر جلب عملية التدقيق من الخادم. تحقق من الاتصال ثم أعد المحاولة.'
              : toAuditErrorSentence(detailError)
          }
          action={
            <Button type="button" variant="outline" onClick={() => void auditLogQuery.refetch()}>
              إعادة المحاولة
            </Button>
          }
        />
      ) : auditLogQuery.data === undefined ? (
        <ErrorState
          title="تعذّر تحميل تفاصيل سجل التدقيق"
          description="لا تتوفر بيانات لعملية التدقيق المحددة."
        />
      ) : (
        <AuditDetailBody auditLog={auditLogQuery.data} />
      )}
    </div>
  )
}

export default AuditDetail
