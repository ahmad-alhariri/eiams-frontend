import { useState } from 'react'
import { useParams } from 'react-router'

import { ActiveCountWarning } from '@/modules/inventory-count/components/active-count-warning'
import { CountQuantityWorkspace } from '@/modules/inventory-count/components/count-quantity-workspace'
import { CountToAdjustmentLaunch } from '@/modules/inventory-count/components/count-to-adjustment-launch'
import { CountVarianceReview } from '@/modules/inventory-count/components/count-variance-review'
import { CountWarehouseName } from '@/modules/inventory-count/components/count-name-fields'
import { useCountConflictRecovery } from '@/modules/inventory-count/hooks/use-count-conflict-recovery'
import { useMaterialDomainQuery } from '@/modules/catalog/hooks/use-catalog-queries'
import {
  useCancelCountMutation,
  useCloseCountMutation,
  useCompleteCountMutation,
  useInventoryCountQuery,
  useSetFreezePolicyMutation,
  useStartCountMutation,
} from '@/modules/inventory-count/hooks/use-count-queries'
import {
  INVENTORY_COUNT_FREEZE_POLICY_LABELS_AR,
  INVENTORY_COUNT_SCOPE_LABELS_AR,
  INVENTORY_COUNT_STATUS_LABELS_AR,
  INVENTORY_COUNT_TYPE_LABELS_AR,
  type CountFreezePolicy,
} from '@/modules/inventory-count/types/inventory-count.types'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'
import { formatDateTime } from '@/shared/utils/format'
import { isConcurrencyConflict } from '@/shared/services/mutation-safety'
import { normalizeApiError } from '@/shared/services/api-error'
import { Button } from '@/shared/ui/button'
import { ConflictRecoveryDialog } from '@/shared/ui/conflict-recovery-dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { Textarea } from '@/shared/ui/textarea'

const FREEZE_POLICIES = Object.keys(
  INVENTORY_COUNT_FREEZE_POLICY_LABELS_AR,
) as readonly CountFreezePolicy[]

/**
 * The start refusal has TWO distinct domain causes on the wire, and each needs
 * its own Arabic remedy: `INVENTORY_COUNTS_SNAPSHOT_EMPTY` means the scope
 * resolved to NO count lines at all — no held material record for the
 * warehouse (a balance row of ANY quantity, including a zero cached balance,
 * or an in-stock asset) or an empty selected-material set — while
 * `INVENTORY_COUNTS_ANOTHER_COUNT_IN_PROGRESS` means a session already holds
 * the warehouse. It is NOT a stock-shortage condition: a zero balance is
 * countable, and a selected material needs no prior stock, so the copy must
 * not demand a positive balance nor tell the user to create stock. The
 * previous single sentence told EVERY failure it was a competing session,
 * which is wrong and unactionable for an empty snapshot. Any other code (or
 * none) falls back to the governed Arabic `normalizeApiError` already picked —
 * never the wire's English `message`.
 */
const START_ERROR_GUIDANCE_AR: Readonly<Record<string, string>> = {
  INVENTORY_COUNTS_SNAPSHOT_EMPTY:
    'لم تُلتقط أي بنود جرد لهذا النطاق. راجع المستودع والمواد المشمولة، أو خطّط لجلسة جديدة بنطاق مناسب.',
  INVENTORY_COUNTS_ANOTHER_COUNT_IN_PROGRESS:
    'توجد جلسة جرد جارية بالفعل لنفس المستودع. أكمل تلك الجلسة أو ألغِها ثم أعد محاولة بدء هذه الجلسة.',
}

/** Inline Arabic for a refused start: the code-specific remedy, else governed copy. */
function startErrorGuidanceAr(error: unknown): string {
  const apiError = normalizeApiError(error)
  const guidance = apiError.code === null ? undefined : START_ERROR_GUIDANCE_AR[apiError.code]
  if (guidance !== undefined) {
    return guidance
  }
  return apiError.detailAr === null ? apiError.titleAr : `${apiError.titleAr} ${apiError.detailAr}`
}

/**
 * Neutral conflict copy for the lifecycle actions (start/complete/close). It
 * asserts nothing about whether the rejected transition was applied: a 409 can
 * be a stale row version, a state conflict or an idempotency conflict, and the
 * response does not distinguish them. Loading the authoritative count is the
 * one honest remedy; staying keeps the current view untouched.
 */
const LIFECYCLE_CONFLICT_TITLE_AR = 'تعارض على جلسة الجرد'
const LIFECYCLE_CONFLICT_DESCRIPTION_AR =
  'رفض الخادم العملية لأن حالة الجلسة على الخادم تختلف عن النسخة المعروضة، وربما عدّلها مستخدم آخر. حمّل النسخة الأحدث وراجعها قبل إعادة المحاولة.'
const LIFECYCLE_CONFLICT_RECOVER_AR = 'تحميل النسخة الأحدث'
const LIFECYCLE_CONFLICT_RECOVERING_AR = 'جارٍ التحميل...'
const LIFECYCLE_CONFLICT_STAY_AR = 'البقاء على النسخة الحالية'

/**
 * The scope's material-domain name, resolved through the catalog domain
 * single-read (`GET /catalog/material-domains/{id}`) — a domain id is NOT a
 * material id. The raw id is never rendered: a neutral Arabic fallback when
 * the read fails.
 */
function CountMaterialDomainName({ materialDomainId }: { materialDomainId: string }) {
  const query = useMaterialDomainQuery(materialDomainId)
  if (query.data !== undefined) {
    return <span>{query.data.name}</span>
  }
  if (query.isError) {
    return <span className="text-muted-foreground">مجال المواد</span>
  }
  return <span className="text-muted-foreground">جارٍ تحميل اسم المجال...</span>
}

/**
 * Live count detail (IC-FE-1). Flat DTO fields only (`warehouseId`,
 * `materialDomainId`, `*AtUtc`, `freezePolicy`, `summary`, `settlement`) — no
 * nested `warehouse` object, no `createdBy`, no `notes`, no reference
 * numbering. Permissions: Start and the freeze-policy control require
 * `count.plan`; abort is gated by its own `count.abort` (RESOLUTION-011) with
 * a mandatory, length-capped reason sent to `POST /{countId}/cancel`.
 */
export default function CountDetailPage() {
  const { countId } = useParams<{ countId: string }>()
  const id = countId ?? ''
  const countQuery = useInventoryCountQuery(countId)
  const startMutation = useStartCountMutation(id)
  const completeMutation = useCompleteCountMutation(id)
  const closeMutation = useCloseCountMutation(id)
  const cancelMutation = useCancelCountMutation(id)
  const freezeMutation = useSetFreezePolicyMutation(id)
  const { has } = usePermission()
  const { confirm: openConfirm, element: confirmDialog } = useConfirm()
  const count = countQuery.data

  // A 409 on start/complete/close opens the same neutral recovery the quantity
  // workspace uses: reload the authoritative count (fresh status and
  // rowVersion) or stay. This page shows no lines, so only the count read is
  // refetched.
  const recovery = useCountConflictRecovery({
    refetchCount: async () => countQuery.refetch(),
  })

  // Abort draft (count.abort): mandatory non-blank reason ≤ 500 chars,
  // validated in the UI before any request is built.
  const [abortReason, setAbortReason] = useState('')
  const [abortError, setAbortError] = useState<string | null>(null)
  const [cancelError, setCancelError] = useState<string | null>(null)

  // Freeze-policy draft (count.plan): reason required unless SoftFreeze.
  // The page renders before the count query resolves, so the server value is
  // adopted on first data (and on any later server change) ONLY while the
  // user has not edited the draft: once dirty, a background refetch never
  // stomps the in-progress selection/reason — the save guard still compares
  // against the freshest `count.freezePolicy` from the latest render.
  const [freezePolicy, setFreezePolicy] = useState<CountFreezePolicy>('SoftFreeze')
  const [freezePolicyReason, setFreezePolicyReason] = useState('')
  const [freezeError, setFreezeError] = useState<string | null>(null)
  const [freezeDraftDirty, setFreezeDraftDirty] = useState(false)
  const [freezeSyncedCountId, setFreezeSyncedCountId] = useState<string | null>(null)
  const [freezeSyncedPolicy, setFreezeSyncedPolicy] = useState<CountFreezePolicy | null>(null)

  if (count !== undefined) {
    const isDifferentCount = freezeSyncedCountId !== count.id
    if (isDifferentCount || (!freezeDraftDirty && freezeSyncedPolicy !== count.freezePolicy)) {
      setFreezeSyncedCountId(count.id)
      setFreezeSyncedPolicy(count.freezePolicy)
      setFreezePolicy(count.freezePolicy)
      if (isDifferentCount) {
        setFreezeDraftDirty(false)
        setFreezePolicyReason('')
        setFreezeError(null)
      }
    }
  }

  if (countQuery.isLoading) {
    return <LoadingSpinner label="جارٍ تحميل جلسة الجرد..." />
  }
  if (countQuery.isError || count === undefined) {
    return (
      <ErrorState
        title="تعذّر تحميل جلسة الجرد"
        description="تعذّر جلب بيانات هذه الجلسة. حاول مرة أخرى."
        action={
          <Button variant="outline" onClick={() => void countQuery.refetch()}>
            إعادة المحاولة
          </Button>
        }
      />
    )
  }

  /**
   * Only a CONCURRENT-EDIT 409 opens the neutral recovery dialog (the same
   * recognizer the document detail uses); its refetch is the documented
   * remedy for a stale row version. A state 409 (e.g. another session already
   * holds the warehouse) keeps its own governed Arabic copy instead, and the
   * rejected transition is never retried automatically.
   */
  const reportLifecycleConflict = (error: unknown) => {
    if (isConcurrencyConflict(error)) {
      recovery.reportConflict()
    }
  }

  const handleStart = async () => {
    const confirmed = await openConfirm({
      title: 'بدء جلسة الجرد',
      message:
        'سيتم التقاط لقطة من أرصدة المستودع الحالية ككميات دفترية للجلسة، وستصبح الجلسة جارية. هل تريد المتابعة؟',
      confirmLabel: 'بدء الجلسة',
    })
    if (confirmed.confirmed) {
      startMutation.mutate(count.rowVersion, { onError: reportLifecycleConflict })
    }
  }

  const handleComplete = async () => {
    const confirmed = await openConfirm({
      title: 'إكمال الجلسة',
      message: 'سيُحسب عدد البنود ذات الفرق ويُقفل الجرد. تأكد من إدخال سبب لكل فرق قبل الإكمال.',
      confirmLabel: 'إكمال',
    })
    if (confirmed.confirmed) {
      completeMutation.mutate(count.rowVersion, { onError: reportLifecycleConflict })
    }
  }

  const handleClose = async () => {
    const confirmed = await openConfirm({
      title: 'إغلاق الجلسة',
      message: 'سيُغلق الجرد نهائياً ولا يمكن تعديله بعد الإغلاق. هل تريد المتابعة؟',
      confirmLabel: 'إغلاق',
    })
    if (confirmed.confirmed) {
      closeMutation.mutate(count.rowVersion, { onError: reportLifecycleConflict })
    }
  }

  /** Blank or over-long reasons are refused BEFORE the wire request. */
  const handleAbort = () => {
    const reason = abortReason.trim()
    if (reason === '') {
      setAbortError('سبب الإلغاء مطلوب.')
      return
    }
    if (reason.length > 500) {
      setAbortError('يجب ألا يتجاوز سبب الإلغاء 500 محرف.')
      return
    }
    setAbortError(null)
    cancelMutation.mutate(
      { expectedRowVersion: count.rowVersion, reason },
      {
        onSuccess: () => {
          setAbortReason('')
          setCancelError(null)
        },
        onError: (error: unknown) => {
          const apiError = normalizeApiError(error)
          setCancelError(
            `${apiError.titleAr}${apiError.detailAr === null ? '' : ` — ${apiError.detailAr}`}`,
          )
        },
      },
    )
  }

  const handleFreezePolicySave = () => {
    if (freezePolicy === count.freezePolicy) {
      setFreezeError('السياسة المختارة هي السياسة الحالية بالفعل.')
      return
    }
    const reason = freezePolicyReason.trim()
    if (freezePolicy !== 'SoftFreeze' && reason === '') {
      setFreezeError('يجب إدخال سبب عند اختيار تجميد غير مرن.')
      return
    }
    setFreezeError(null)
    freezeMutation.mutate(
      {
        freezePolicy,
        ...(freezePolicy === 'SoftFreeze' ? {} : { freezePolicyReason: reason }),
        expectedRowVersion: count.rowVersion,
      },
      {
        onSuccess: () => {
          setFreezePolicyReason('')
          setFreezeDraftDirty(false)
          setFreezeError(null)
        },
      },
    )
  }

  const isPlanned = count.status === 'Planned'
  const isActive = count.status === 'InProgress'
  const isReviewable =
    count.status === 'InProgress' || count.status === 'Completed' || count.status === 'Closed'
  const canComplete = count.status === 'InProgress'
  const canClose = count.status === 'Completed'
  const canAbort = isActive
  const startError = startMutation.error === null ? null : startErrorGuidanceAr(startMutation.error)

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title={`${INVENTORY_COUNT_TYPE_LABELS_AR[count.countType]} — ${INVENTORY_COUNT_SCOPE_LABELS_AR[count.scopeType]}`}
        subtitle={INVENTORY_COUNT_STATUS_LABELS_AR[count.status]}
      />
      <div className="grid gap-5">
        <ContentCard title="بيانات الجلسة">
          <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
            <DetailField label="الحالة">
              {INVENTORY_COUNT_STATUS_LABELS_AR[count.status]}
            </DetailField>
            {/* Display names resolve per id (`GET /warehouses/{id}`); the raw id never crashes. */}
            <DetailField label="المستودع">
              <CountWarehouseName warehouseId={count.warehouseId} />
            </DetailField>
            <DetailField label="نوع الجرد">
              {INVENTORY_COUNT_TYPE_LABELS_AR[count.countType]}
            </DetailField>
            {/* Freeze policy straight from the DTO (F9), never hard-coded. */}
            <DetailField label="سياسة التجميد">
              {INVENTORY_COUNT_FREEZE_POLICY_LABELS_AR[count.freezePolicy]}
            </DetailField>
            <DetailField label="النطاق">
              <div className="flex flex-col gap-1">
                <span>{INVENTORY_COUNT_SCOPE_LABELS_AR[count.scopeType]}</span>
                {count.scopeType === 'MaterialDomain' && count.materialDomainId !== null ? (
                  <CountMaterialDomainName materialDomainId={count.materialDomainId} />
                ) : null}
                {count.scopeType === 'SelectedMaterials' ? (
                  <span className="text-muted-foreground">مواد محددة (انظر البنود)</span>
                ) : null}
              </div>
            </DetailField>
            <DetailField label="بدأت في" ltr>
              {count.startedAtUtc === null ? '—' : formatDateTime(count.startedAtUtc)}
            </DetailField>
            <DetailField label="اكتملت في" ltr>
              {count.completedAtUtc === null ? '—' : formatDateTime(count.completedAtUtc)}
            </DetailField>
            <DetailField label="أُغلقت في" ltr>
              {count.closedAtUtc === null ? '—' : formatDateTime(count.closedAtUtc)}
            </DetailField>
            <DetailField label="أُلغيت في" ltr>
              {count.abortedAtUtc === null ? '—' : formatDateTime(count.abortedAtUtc)}
            </DetailField>
          </dl>
        </ContentCard>

        {isPlanned ? (
          <ContentCard
            title="بدء الجلسة"
            description="عند بدء الجلسة يلتقط الخادم كميات الأرصدة الحالية ككميات دفترية لكل بند ضمن النطاق، وتنتقل الجلسة إلى قيد التنفيذ."
          >
            <div className="grid min-w-0 gap-4">
              {has('count.plan') ? (
                <Button
                  className="w-full sm:w-auto"
                  onClick={() => void handleStart()}
                  disabled={startMutation.isPending}
                >
                  {startMutation.isPending ? 'جارٍ البدء...' : 'بدء الجلسة والتقاط اللقطة'}
                </Button>
              ) : null}
              {startError !== null ? (
                <p role="alert" className="text-sm break-words text-destructive">
                  {startError}
                </p>
              ) : null}
              {has('count.plan') ? (
                <div className="grid min-w-0 gap-2 rounded-lg border border-border p-4">
                  <h3 className="text-sm font-medium text-foreground">تعديل سياسة التجميد</h3>
                  <div className="flex min-w-0 flex-wrap items-end gap-3">
                    <div className="grid w-full min-w-0 gap-1 sm:w-auto">
                      <label htmlFor="count-freeze-policy" className="text-sm text-foreground">
                        السياسة
                      </label>
                      <Select
                        value={freezePolicy}
                        onValueChange={(value) => {
                          setFreezePolicy((value ?? 'SoftFreeze') as CountFreezePolicy)
                          setFreezeDraftDirty(true)
                        }}
                      >
                        <SelectTrigger id="count-freeze-policy" className="w-full sm:w-64">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FREEZE_POLICIES.map((policy) => (
                            <SelectItem key={policy} value={policy}>
                              {INVENTORY_COUNT_FREEZE_POLICY_LABELS_AR[policy]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid w-full min-w-0 gap-1 sm:w-auto">
                      <label htmlFor="count-freeze-reason" className="text-sm text-foreground">
                        السبب {freezePolicy === 'SoftFreeze' ? '(غير مطلوب)' : '(مطلوب)'}
                      </label>
                      <Textarea
                        id="count-freeze-reason"
                        value={freezePolicyReason}
                        onChange={(event) => {
                          setFreezePolicyReason(event.target.value)
                          setFreezeDraftDirty(true)
                        }}
                        placeholder="سبب سياسة التجميد"
                        className="w-full sm:w-80"
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full sm:w-auto"
                      onClick={handleFreezePolicySave}
                      disabled={freezeMutation.isPending}
                    >
                      {freezeMutation.isPending ? 'جارٍ الحفظ...' : 'حفظ السياسة'}
                    </Button>
                  </div>
                  {freezeError !== null ? (
                    <p role="alert" className="text-sm text-destructive">
                      {freezeError}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          </ContentCard>
        ) : null}

        {/* Freeze advisory while the session is active (F9): the contract's own freeze-status endpoint. */}
        {isActive ? <ActiveCountWarning warehouseId={count.warehouseId} /> : null}

        {isActive ? (
          <ContentCard title="بنود الجرد">
            <CountQuantityWorkspace countId={count.id} countRowVersion={count.rowVersion} />
          </ContentCard>
        ) : null}

        {canAbort && has('count.abort') ? (
          <ContentCard
            title="إلغاء الجلسة"
            description="الإلغاء يرفع الجلسة قيد التنفيذ نهائياً؛ السبب إلزامي ويُوثَّق في سجل التفتيش."
          >
            <div className="grid min-w-0 gap-2">
              <Textarea
                aria-label="سبب إلغاء جلسة الجرد"
                value={abortReason}
                onChange={(event) => {
                  setAbortReason(event.target.value)
                  setAbortError(null)
                }}
                placeholder="سبب إلغاء الجلسة"
                className="w-full max-w-2xl"
              />
              {abortError !== null ? (
                <p role="alert" className="text-sm text-destructive">
                  {abortError}
                </p>
              ) : null}
              {cancelError !== null ? (
                <p role="alert" className="text-sm text-destructive">
                  {cancelError}
                </p>
              ) : null}
              <Button
                type="button"
                variant="destructive"
                className="w-fit"
                data-slot="count-abort"
                onClick={handleAbort}
                disabled={cancelMutation.isPending}
              >
                {cancelMutation.isPending ? 'جارٍ الإلغاء...' : 'إلغاء الجلسة'}
              </Button>
            </div>
          </ContentCard>
        ) : null}

        {isReviewable ? (
          <ContentCard title="مراجعة الفروقات">
            <CountVarianceReview
              countId={count.id}
              summary={count.summary}
              canComplete={canComplete}
              canClose={canClose}
              onComplete={() => void handleComplete()}
              onClose={() => void handleClose()}
              isCompleting={completeMutation.isPending}
              isClosing={closeMutation.isPending}
              completeError={
                completeMutation.error === null
                  ? null
                  : 'تعذّر إكمال الجلسة. تحقق من تسجيل أسباب الفروقات أو حدّث الصفحة.'
              }
              closeError={
                closeMutation.error === null
                  ? null
                  : 'تعذّر إغلاق الجلسة. حدّث الصفحة وحاول مجدداً.'
              }
            />
          </ContentCard>
        ) : null}

        <CountToAdjustmentLaunch count={count} />
      </div>
      {recovery.conflict.active ? (
        <ConflictRecoveryDialog
          descriptionAr={LIFECYCLE_CONFLICT_DESCRIPTION_AR}
          isRefreshing={recovery.conflict.isRefreshing}
          onDismiss={recovery.dismiss}
          onRecover={() => void recovery.recover()}
          recoveringLabelAr={LIFECYCLE_CONFLICT_RECOVERING_AR}
          recoverLabelAr={LIFECYCLE_CONFLICT_RECOVER_AR}
          slot="count-lifecycle-conflict-dialog"
          stayLabelAr={LIFECYCLE_CONFLICT_STAY_AR}
          titleAr={LIFECYCLE_CONFLICT_TITLE_AR}
        />
      ) : null}
      {confirmDialog}
    </div>
  )
}
