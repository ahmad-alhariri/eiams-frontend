import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react'
import type { DeepPartial, Resolver } from 'react-hook-form'
import { FormProvider, useForm, useWatch } from 'react-hook-form'
import { useBlocker, useNavigate } from 'react-router'
import { z } from 'zod'

import { ROUTE_METADATA, ROUTE_PATHS } from '@/config/routes'
import { IssueLineAssetSelector } from '@/modules/issue/components/issue-line-asset-selector'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
import {
  IssueRecipientSection,
  issuePetalFormSchema,
} from '@/modules/issue/components/issue-recipient-section'
import { IssueResponsibilityPreview } from '@/modules/issue/components/issue-responsibility-preview'
import { useIssueLineBalances } from '@/modules/issue/hooks/use-issue-line-balances'
import { toIssueInfo } from '@/modules/issue/schemas/issue-info.schema'
import {
  QuantityLineEditor,
  type QuantityLineCapabilityGate,
} from '@/shared/documents/components/quantity-line-editor'
import { BalanceReadError } from '@/shared/documents/components/balance-read-error'
import {
  buildCompleteDraftRequest,
  DocumentHeaderSection,
  documentHeaderSchema,
} from '@/shared/documents/document-header-form'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import {
  baseQuantityForBalance,
  createEmptyQuantityLine,
  linesHaveUniqueMaterials,
  needsBaseQuantityPreview,
  overBalance,
  quantityLineSchema,
  toCompleteDraftLines,
} from '@/shared/documents/schemas/document-lines.schemas'
import {
  documentDraftMutationError,
  DraftPaperReferenceError,
  DRAFT_PAPER_REFERENCE_FAILURE_AR,
  useCompleteDraftMutation,
  useRetryPaperReferenceMutation,
} from '@/shared/documents/use-document-draft-mutations'
import { PageHeader } from '@/shared/layout/page-header'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { toast } from '@/shared/ui/toast-manager'
import { formatNumber, toArabicDigits } from '@/shared/utils/format'

/**
 * The form mirrors the RHF groups the shared sections register: the spine
 * lives under `header.*`, the IssueTo petal under `petal.issueTo.*` — with its
 * selection-time display-name sibling `petal.issueToDisplayName` (e16-t03), a
 * FORM-only value the responsibility preview reads; the live write body carries
 * no display name, the server resolves the recipient itself — and the quantity
 * lines under `lines.*`.
 *
 * D-IAR-01: Asset-kind lines select EXISTING assets via
 * `IssueLineAssetSelector` (mounted through `assetSlotForLine` below); the
 * count of selected assets must equal the line quantity, enforced by
 * `assetCountMismatchMessageAr` before the request fires.
 *
 * Live balance guards (e16-t04): every selected line's material is looked up
 * in the source warehouse via `useIssueLineBalances`; known balances render a
 * per-line hint through the editor seam, and any over-balance line blocks
 * persistence with an Arabic message before the request fires. A FAILED lookup
 * is reported through the shared `BalanceReadError` line with a retry and also
 * blocks persistence (e24-t10 / B3) — never as a zero balance.
 */
const EMPTY_LINES_MESSAGE_AR = 'أضف بنداً واحداً على الأقل.'

const issueDocumentFormSchema = z.object({
  header: documentHeaderSchema,
  petal: issuePetalFormSchema.shape.petal,
  lines: z
    .array(quantityLineSchema)
    .min(1, EMPTY_LINES_MESSAGE_AR)
    .refine(linesHaveUniqueMaterials, {
      message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
    }),
})

export type IssueDocumentFormValues = z.infer<typeof issueDocumentFormSchema>

const DEFAULT_VALUES: DeepPartial<IssueDocumentFormValues> = {
  header: {
    warehouseId: '',
    paperDocumentNumber: '',
  },
  petal: {
    issueTo: {
      recipientType: '',
      recipientId: '',
      issueReason: '',
    } as unknown as IssueDocumentFormValues['petal']['issueTo'],
    issueToDisplayName: '',
  },
  lines: [createEmptyQuantityLine()],
}

/** Stable fallback so the useWatch result never invalidates the memos below. */
const EMPTY_LINES: IssueDocumentFormValues['lines'] = []

const DISCARD_CHANGES_TITLE_AR = 'إلغاء التغييرات غير المحفوظة'
const DISCARD_CHANGES_MESSAGE_AR =
  'لديك تغييرات غير محفوظة في هذا السند. سيؤدي الإلغاء إلى فقدان جميع البيانات التي أدخلتها. هل تريد المتابعة؟'
const CONFIRM_DISCARD_LABEL_AR = 'تأكيد الإلغاء'
const KEEP_EDITING_LABEL_AR = 'متابعة التحرير'

/**
 * New issue draft page (epic e16, bead eiams-frontend-1mg5): composes the
 * contract spine (source warehouse + paper number/year), the polymorphic
 * IssueTo recipient section with the responsibility preview, and the shared
 * quantity-line editor wired to live warehouse balances. Submission flattens
 * everything into a `WarehouseDocumentDraftRequest` via `buildDraftRequest` —
 * the recipient display name captured at selection time rides along so drafts
 * reload with a readable recipient.
 */
export default function IssueDocumentFormPage() {
  const navigate = useNavigate()
  const createMutation = useCompleteDraftMutation()
  const [capabilityGate, setCapabilityGate] = useState<QuantityLineCapabilityGate>({
    status: 'ready',
  })
  const form = useForm<IssueDocumentFormValues>({
    resolver: zodResolver(issueDocumentFormSchema) as Resolver<IssueDocumentFormValues>,
    defaultValues: DEFAULT_VALUES,
    mode: 'onChange',
  })
  const isSubmitting = form.formState.isSubmitting
  const isCapabilityUnverified = capabilityGate.status !== 'ready'
  // One guard governs every in-app exit: the Cancel button's navigate and any
  // other route change (sidebar, breadcrumb, back) while the draft is dirty.
  // `skipBlockRef` lets a successful save navigate to the detail page without
  // being intercepted by the unsaved-changes confirmation.
  const isDirty = form.formState.isDirty
  const skipBlockRef = useRef(false)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !skipBlockRef.current && isDirty && currentLocation.pathname !== nextLocation.pathname,
  )
  const warehouseSelector = useScopedWarehouseSelector()
  // A rejected paper-reference write is a PARTIAL failure: the draft already
  // exists. Keep its id for the recovery surface instead of collapsing it into
  // the generic "nothing was saved" banner.
  const paperReferenceFailure =
    createMutation.error instanceof DraftPaperReferenceError ? createMutation.error : null
  const retryPaperReference = useRetryPaperReferenceMutation(
    paperReferenceFailure?.createdDocument.id ?? null,
  )
  const submitErrorMessage =
    createMutation.error === null || paperReferenceFailure !== null
      ? null
      : documentDraftMutationError(createMutation.error)
  const retryErrorMessage =
    retryPaperReference.error === null
      ? null
      : documentDraftMutationError(retryPaperReference.error)
  const headerWarehouseId = useWatch({ control: form.control, name: 'header.warehouseId' })
  const lines = useWatch({ control: form.control, name: 'lines' }) ?? EMPTY_LINES

  const materialIds = useMemo(() => lines.map((line) => line?.materialId ?? ''), [lines])
  const {
    balanceByMaterialId,
    isLoading: balancesLoading,
    isError: balancesFailed,
    retry: retryBalances,
  } = useIssueLineBalances(headerWarehouseId || undefined, materialIds)

  const conversionPreviewUnavailable = useMemo(
    () => lines.some((line) => needsBaseQuantityPreview(line)),
    [lines],
  )

  /**
   * First over-balance line, or null while every known balance covers its
   * request. A line whose balance read FAILED is absent from the map, so
   * `balance === undefined` skips it (e24-t10 / B3): the form must not print
   * "quantity exceeds the available balance (0)" — or any other number — for a
   * quantity the server never returned. The failed read is reported honestly
   * below instead, and it still blocks Save (fail closed) until it recovers.
   */
  const overBalanceMessageAr = useMemo(() => {
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if ((line?.materialId ?? '') === '') continue
      const balance = balanceByMaterialId.get(line?.materialId ?? '')
      if (balance === undefined) continue // unknown/loading → never blocks
      const available = balance === null ? 0 : balance
      if (overBalance(balance, baseQuantityForBalance(line ?? {}))) {
        // Same numeral policy as the per-line hint (`balanceHintAr` → formatNumber):
        // alert and hint sit on one screen, so the balance must read identically.
        return `الكمية المطلوبة في البند ${toArabicDigits(index + 1)} تتجاوز الرصيد المتاح (${formatNumber(available)}).`
      }
    }
    return null
  }, [balanceByMaterialId, lines])

  /** D-IAR-01: Asset-kind lines must select exactly `quantity` existing assets. */
  const assetCountMismatchMessageAr = useMemo(() => {
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (line?.materialKind !== 'Asset') continue
      const selected = line.assetIds ?? []
      if (selected.length !== (line.quantity ?? 0)) {
        return `البند ${toArabicDigits(index + 1)}: يجب أن يساوي عدد الأصول المحددة الكمية المطلوبة.`
      }
    }
    return null
  }, [lines])

  // Fail CLOSED: an unverifiable balance blocks persistence, but the reason
  // shown to the user is the failed read — never a fabricated shortfall
  // (AGENTS.md rule 3, D-LIFE-01: the server owns the balance decision).
  const saveDisabled =
    isSubmitting ||
    isCapabilityUnverified ||
    balancesLoading ||
    balancesFailed ||
    conversionPreviewUnavailable ||
    overBalanceMessageAr !== null ||
    assetCountMismatchMessageAr !== null
  const onCapabilityGateChange = useCallback((nextGate: QuantityLineCapabilityGate) => {
    setCapabilityGate((currentGate) => {
      if (currentGate.status === 'ready' && nextGate.status === 'ready') return currentGate
      if (
        currentGate.status !== 'ready' &&
        nextGate.status !== 'ready' &&
        currentGate.status === nextGate.status &&
        currentGate.messageAr === nextGate.messageAr
      ) {
        return currentGate
      }
      return nextGate
    })
  }, [])

  const goToCreatedDraft = (documentId: string) => {
    // The form is still dirty; the save/recovery owns this navigation.
    skipBlockRef.current = true
    navigate(ROUTE_PATHS.documentIssueDetail.replace(':documentId', documentId))
  }

  const onRetryPaperReference = async () => {
    if (paperReferenceFailure === null) return
    try {
      // Only the paper pair is rewritten — `complete-draft` is never repeated.
      await retryPaperReference.mutateAsync(paperReferenceFailure.paperReference)
      createMutation.reset()
      toast.success({ title: 'تم حفظ الرقم الورقي.' })
      goToCreatedDraft(paperReferenceFailure.createdDocument.id)
    } catch {
      // `retryPaperReference.error` renders the Arabic failure inline.
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const currentLines = form.getValues().lines
    const currentConversionPreviewUnavailable = currentLines.some((line) =>
      needsBaseQuantityPreview(line),
    )
    const currentOverBalance = currentLines.some((line) => {
      const balance = balanceByMaterialId.get(line.materialId)
      return balance !== undefined && overBalance(balance, baseQuantityForBalance(line))
    })
    if (
      capabilityGate.status !== 'ready' ||
      balancesLoading ||
      balancesFailed ||
      currentConversionPreviewUnavailable ||
      currentOverBalance
    ) {
      return
    }
    // Mirror the receiving form's empty-lines guard: a zero-line Issue must
    // never reach the server, where the error reads confusingly. This runs
    // before `handleSubmit` (and the schema `.min(1)` above), so no create
    // request fires; the editor renders the Arabic message under the lines.
    if (form.getValues().lines.length === 0) {
      void form.trigger().then(() => {
        form.setError('lines', { type: 'manual', message: EMPTY_LINES_MESSAGE_AR })
      })
      return
    }
    form.clearErrors('lines')
    void form.handleSubmit(async (values) => {
      const request = buildCompleteDraftRequest<'Issue'>({
        documentType: 'Issue',
        header: values.header,
        lines: toCompleteDraftLines(values.lines),
        petals: {
          issueTo: toIssueInfo(values.petal.issueTo),
        },
      })
      try {
        // `mutate` would be fire-and-forget: `handleSubmit` would settle — and
        // `isSubmitting` would turn false, re-enabling Save — before the create
        // request finishes, so a rapid second click could send a second create.
        // Awaiting `mutateAsync` keeps the guard active until the mutation
        // settles. The rejection is consumed here to avoid an unhandled promise
        // rejection; the mutation's error state still drives the banner below.
        await createMutation.mutateAsync(
          {
            request,
            paperReference: {
              paperDocumentNumber: values.header.paperDocumentNumber,
              paperDocumentYear: values.header.paperDocumentYear,
            },
          },
          {
            onSuccess: (document) => {
              toast.success({ title: 'تم إنشاء سند الصرف.' })
              // The save owns this navigation; clear the guard so the detail
              // route is never held back by the unsaved-changes confirmation.
              skipBlockRef.current = true
              navigate(ROUTE_PATHS.documentIssueDetail.replace(':documentId', document.id))
            },
          },
        )
      } catch {
        // Error feedback is rendered from `createMutation.error`.
      }
    })(event)
  }

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title={ROUTE_METADATA.documentIssueNew.labelAr}
        subtitle="أنشئ سند صرف جديدًا: بيانات المستند الورقي، الجهة المستلمة وسبب الصرف، ثم بنود المواد مع التحقق من الرصيد المتاح."
      />
      <FormProvider {...form}>
        <form data-slot="issue-document-form" onSubmit={onSubmit} noValidate className="grid gap-5">
          <DocumentHeaderSection
            documentType="Issue"
            warehouseSelector={warehouseSelector}
            petalSlot={
              <div className="grid gap-3">
                <IssueRecipientSection disabled={isSubmitting} />
                <IssueResponsibilityPreview />
              </div>
            }
            disabled={isSubmitting}
          />
          <section
            data-slot="issue-lines-section"
            aria-label="بنود الصرف"
            className="grid gap-3 rounded-md border border-border p-4"
          >
            <h2 className="text-sm font-medium text-foreground">بنود الصرف</h2>
            <QuantityLineEditor
              documentType="Issue"
              warehouseId={headerWarehouseId || undefined}
              disabled={isSubmitting}
              capabilityValidation={useWarehouseCapabilityValidation}
              onCapabilityGateChange={onCapabilityGateChange}
              balanceForLine={(index) => balanceByMaterialId.get(materialIds[index] ?? '')}
              assetSlotForLine={(index) => (
                <IssueLineAssetSelector
                  index={index}
                  warehouseId={headerWarehouseId || undefined}
                />
              )}
            />
          </section>
          {capabilityGate.status !== 'ready' ? (
            <p
              data-slot="issue-capability-notice"
              role={capabilityGate.status === 'blocked' ? 'alert' : 'status'}
              aria-live="polite"
              className="rounded-md bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
            >
              {capabilityGate.messageAr}
            </p>
          ) : null}
          {overBalanceMessageAr !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {overBalanceMessageAr}
            </p>
          ) : null}
          {conversionPreviewUnavailable ? (
            <p role="alert" className="text-sm text-destructive">
              تعذّر التحقق من الكمية المحوّلة إلى الوحدة الأساسية. أعد اختيار الوحدة أو أدخل كمية
              صالحة.
            </p>
          ) : null}
          {balancesFailed ? <BalanceReadError onRetry={retryBalances} /> : null}
          {assetCountMismatchMessageAr !== null && !balancesLoading ? (
            <p role="alert" className="text-sm text-destructive">
              {assetCountMismatchMessageAr}
            </p>
          ) : null}
          {balancesLoading ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              جارٍ التحقق من أرصدة المستودع للبنود المختارة...
            </p>
          ) : null}
          {paperReferenceFailure !== null ? (
            <div
              data-slot="draft-paper-reference-recovery"
              role="alert"
              className="grid gap-2 rounded-md border border-border bg-muted p-4 text-sm"
            >
              <p className="font-medium text-foreground">{DRAFT_PAPER_REFERENCE_FAILURE_AR}</p>
              <p className="text-muted-foreground">
                رقم المسودة: {paperReferenceFailure.createdDocument.id}
              </p>
              <p className="text-muted-foreground">
                {documentDraftMutationError(paperReferenceFailure.originalError)}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  onClick={() => goToCreatedDraft(paperReferenceFailure.createdDocument.id)}
                >
                  عرض المسودة
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={retryPaperReference.isPending}
                  onClick={() => void onRetryPaperReference()}
                >
                  {retryPaperReference.isPending
                    ? 'جارٍ حفظ الرقم الورقي...'
                    : 'إعادة حفظ الرقم الورقي'}
                </Button>
              </div>
              {retryErrorMessage !== null ? (
                <p className="text-destructive">{retryErrorMessage}</p>
              ) : null}
            </div>
          ) : null}
          {submitErrorMessage !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {submitErrorMessage}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={saveDisabled} className="min-w-36">
              {isSubmitting ? 'جارٍ الحفظ...' : 'حفظ المسودة'}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => navigate(ROUTE_PATHS.documentIssue)}
            >
              إلغاء
            </Button>
          </div>
        </form>
      </FormProvider>
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        title={DISCARD_CHANGES_TITLE_AR}
        message={DISCARD_CHANGES_MESSAGE_AR}
        confirmLabel={CONFIRM_DISCARD_LABEL_AR}
        cancelLabel={KEEP_EDITING_LABEL_AR}
        onOpenChange={(open) => {
          if (!open && blocker.state === 'blocked') blocker.reset()
        }}
        onConfirm={() => {
          if (blocker.state === 'blocked') blocker.proceed()
        }}
      />
    </div>
  )
}
