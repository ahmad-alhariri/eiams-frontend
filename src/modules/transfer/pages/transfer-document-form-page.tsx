import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo, useRef, type FormEvent } from 'react'
import type { DeepPartial, Resolver } from 'react-hook-form'
import { FormProvider, useForm, useWatch } from 'react-hook-form'
import { useBlocker, useNavigate } from 'react-router'
import { z } from 'zod'

import { TransferDestinationSection } from '@/modules/transfer/components/transfer-destination-section'
import {
  buildTransferPetal,
  transferPetalFormSchema,
} from '@/modules/transfer/schemas/transfer-info.schema'
import { useIssueLineBalances } from '@/modules/issue/hooks/use-issue-line-balances'
import { ROUTE_METADATA, ROUTE_PATHS } from '@/config/routes'
import { QuantityLineEditor } from '@/shared/documents/components/quantity-line-editor'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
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
  useCompleteDraftMutation,
} from '@/shared/documents/use-document-draft-mutations'
import { PageHeader } from '@/shared/layout/page-header'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { formatNumber } from '@/shared/utils/format'

/**
 * The form mirrors the RHF groups the shared sections register: the spine
 * lives under `header.*`, the TransferInfo petal under `petal.transferInfo`
 * (the live petal carries the destination warehouse as an ID, so there is no
 * selection-time name sibling), and the quantity lines under `lines.*`.
 *
 * Transfer material rules (e17-t04 / PRD §12.4): only consumable/durable
 * materials transfer in v1 — asset-kind lines are blocked with an Arabic
 * message (asset transfers go through Issue + Receiving). Outbound balance
 * ceiling: every line is checked against the source warehouse's live balance;
 * any over-balance line blocks persistence (atomic post would fail anyway). A
 * FAILED balance read is reported through the shared `BalanceReadError` line
 * with a retry and also blocks persistence (e24-t10 / B3) — never as a zero
 * balance.
 */
const EMPTY_LINES_MESSAGE_AR = 'أضف بنداً واحداً على الأقل.'

const transferDocumentFormSchema = z.object({
  header: documentHeaderSchema,
  petal: transferPetalFormSchema.shape.petal,
  lines: z
    .array(quantityLineSchema)
    .min(1, EMPTY_LINES_MESSAGE_AR)
    .refine(linesHaveUniqueMaterials, {
      message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
    }),
})

export type TransferDocumentFormValues = z.infer<typeof transferDocumentFormSchema>

const DEFAULT_VALUES: DeepPartial<TransferDocumentFormValues> = {
  header: {
    warehouseId: '',
    paperDocumentNumber: '',
  },
  petal: {
    transferInfo: {
      destinationWarehouseId: '',
      transferReason: '',
    },
  },
  lines: [createEmptyQuantityLine()],
}

/** Stable fallback so the useWatch result never invalidates the memos below. */
const EMPTY_LINES: TransferDocumentFormValues['lines'] = []

const DISCARD_CHANGES_TITLE_AR = 'إلغاء التغييرات غير المحفوظة'
const DISCARD_CHANGES_MESSAGE_AR =
  'لديك تغييرات غير محفوظة في هذا السند. سيؤدي الإلغاء إلى فقدان جميع البيانات التي أدخلتها. هل تريد المتابعة؟'
const CONFIRM_DISCARD_LABEL_AR = 'تأكيد الإلغاء'
const KEEP_EDITING_LABEL_AR = 'متابعة التحرير'

/**
 * New transfer draft page (epic e17, beads e17-t04/t05/t06): composes the
 * contract spine (source warehouse + paper number/year), the TransferInfo
 * destination section, and the shared quantity-line editor wired to live
 * source-warehouse balances and the Transfer capability gate. Submission
 * flattens everything into a `WarehouseDocumentDraftRequest` via
 * `buildCompleteDraftRequest`.
 */
export default function TransferDocumentFormPage() {
  const navigate = useNavigate()
  const createMutation = useCompleteDraftMutation()
  const form = useForm<TransferDocumentFormValues>({
    resolver: zodResolver(transferDocumentFormSchema) as Resolver<TransferDocumentFormValues>,
    defaultValues: DEFAULT_VALUES,
    mode: 'onChange',
  })
  const isSubmitting = form.formState.isSubmitting
  // One guard governs every in-app exit: the Cancel button's navigate and any
  // other route change (sidebar, breadcrumb, back) while the draft is dirty.
  // `skipBlockRef` lets a successful save navigate to the detail page without
  // being intercepted by the unsaved-changes confirmation. (Same pattern as
  // the Issue/Receiving forms; neither adds a `beforeunload` guard, so
  // Transfer does not either.)
  const isDirty = form.formState.isDirty
  const skipBlockRef = useRef(false)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !skipBlockRef.current && isDirty && currentLocation.pathname !== nextLocation.pathname,
  )
  const warehouseSelector = useScopedWarehouseSelector()
  const submitErrorMessage =
    createMutation.error === null ? null : documentDraftMutationError(createMutation.error)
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
        return `الكمية المطلوبة في البند ${index + 1} تتجاوز الرصيد المتاح في المستودع المصدر (${formatNumber(available)}).`
      }
    }
    return null
  }, [balanceByMaterialId, lines])

  // Fail CLOSED: an unverifiable source balance blocks persistence, but the
  // reason shown to the user is the failed read — never a fabricated shortfall
  // (AGENTS.md rule 3, D-LIFE-01: the server owns the balance decision).
  const saveDisabled =
    isSubmitting ||
    balancesLoading ||
    balancesFailed ||
    conversionPreviewUnavailable ||
    overBalanceMessageAr !== null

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
      balancesLoading ||
      balancesFailed ||
      currentConversionPreviewUnavailable ||
      currentOverBalance
    ) {
      return
    }
    // Mirror the Issue/Receiving forms' empty-lines guard: a zero-line
    // Transfer must never reach the server, where the error reads
    // confusingly. This runs before `handleSubmit` (and the schema `.min(1)`
    // above), so no create request fires; the editor renders the Arabic
    // message under the lines.
    if (form.getValues().lines.length === 0) {
      void form.trigger().then(() => {
        form.setError('lines', { type: 'manual', message: EMPTY_LINES_MESSAGE_AR })
      })
      return
    }
    form.clearErrors('lines')
    void form.handleSubmit(async (values) => {
      const request = buildCompleteDraftRequest<'Transfer'>({
        documentType: 'Transfer',
        header: values.header,
        lines: toCompleteDraftLines(values.lines),
        petals: {
          transferInfo: buildTransferPetal(values.petal),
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
              // The save owns this navigation; clear the guard so the detail
              // route is never held back by the unsaved-changes confirmation.
              skipBlockRef.current = true
              navigate(ROUTE_PATHS.documentTransferDetail.replace(':documentId', document.id))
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
        title={ROUTE_METADATA.documentTransferNew.labelAr}
        subtitle="أنشئ سند تحويل جديدًا: بيانات المستند الورقي، مستودع الوجهة وسبب التحويل، ثم بنود المواد مع التحقق من رصيد المستودع المصدر."
      />
      <FormProvider {...form}>
        <form
          data-slot="transfer-document-form"
          onSubmit={onSubmit}
          noValidate
          className="grid gap-5"
        >
          <DocumentHeaderSection
            documentType="Transfer"
            warehouseSelector={warehouseSelector}
            petalSlot={
              <TransferDestinationSection
                sourceWarehouseId={headerWarehouseId === '' ? undefined : headerWarehouseId}
                disabled={isSubmitting}
              />
            }
            disabled={isSubmitting}
          />
          <section
            data-slot="transfer-lines-section"
            aria-label="بنود التحويل"
            className="grid gap-3 rounded-md border border-border p-4"
          >
            <h2 className="text-sm font-medium text-foreground">بنود التحويل</h2>
            <QuantityLineEditor
              capabilityValidation={useWarehouseCapabilityValidation}
              documentType="Transfer"
              warehouseId={headerWarehouseId || undefined}
              disabled={isSubmitting}
              balanceForLine={(index) => balanceByMaterialId.get(materialIds[index] ?? '')}
            />
          </section>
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
          {balancesLoading ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">
              جارٍ التحقق من أرصدة المستودع المصدر للبنود المختارة...
            </p>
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
              onClick={() => navigate(ROUTE_PATHS.documentTransfer)}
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
