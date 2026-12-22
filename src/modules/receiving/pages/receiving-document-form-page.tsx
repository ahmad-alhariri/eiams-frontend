import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useRef, useState, type FormEvent } from 'react'
import type { DeepPartial, Resolver } from 'react-hook-form'
import { FormProvider, useForm, useWatch } from 'react-hook-form'
import { useBlocker, useNavigate } from 'react-router'
import { z } from 'zod'

import { ROUTE_METADATA, ROUTE_PATHS } from '@/config/routes'
import { ReceivingPetalForm } from '@/modules/receiving/components/receiving-petal-form'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
import {
  fromReceivingInfo,
  receivingInfoSchema,
  toReceivingInfo,
} from '@/modules/receiving/schemas/receiving-info.schema'
import {
  AssetLineEditor,
  type AssetLineCapabilityGate,
} from '@/shared/documents/components/asset-line-editor'
import {
  QuantityLineEditor,
  type QuantityLineCapabilityGate,
} from '@/shared/documents/components/quantity-line-editor'
import {
  buildCompleteDraftRequest,
  DocumentHeaderSection,
  documentHeaderSchema,
} from '@/shared/documents/document-header-form'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import {
  assetLineSchema,
  createEmptyQuantityLine,
  linesHaveUniqueMaterials,
  quantityLineSchema,
  toCompleteDraftAssetLines,
  toCompleteDraftLines,
  type AssetLineValues,
} from '@/shared/documents/schemas/document-lines.schemas'
import {
  documentDraftMutationError,
  DraftPaperReferenceError,
  DRAFT_PAPER_REFERENCE_FAILURE_AR,
  useCompleteDraftMutation,
  useRetryPaperReferenceMutation,
} from '@/shared/documents/use-document-draft-mutations'
import { PageHeader } from '@/shared/layout/page-header'
import { toast } from '@/shared/ui/toast-manager'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

/**
 * The form mirrors the RHF groups the shared sections register: the spine
 * lives under `header.*`, the ReceivingInfo petal under
 * `petal.receivingInfo.*`, the quantity lines under `lines.*` and the asset
 * capture lines under `assetLines.*` (the asset editor's `namePrefix`).
 * Material kinds are partitioned between the two containers by the editors'
 * loaders, so cross-container duplicates are impossible; each container only
 * guards internal uniqueness.
 *
 * The "at least one line" rule cannot live in an outer `superRefine`: this
 * zod version skips an object's refinements when an inner `z.number()`
 * fails (the empty `paperDocumentYear`), so the submit path enforces it
 * before the resolver runs.
 */
const receivingDocumentFormSchema = z.object({
  header: documentHeaderSchema,
  petal: z.object({
    receivingInfo: receivingInfoSchema,
  }),
  lines: z.array(quantityLineSchema).refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  }),
  assetLines: z.array(assetLineSchema).refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  }),
})

export type ReceivingDocumentFormValues = z.infer<typeof receivingDocumentFormSchema>

const DEFAULT_VALUES: DeepPartial<ReceivingDocumentFormValues> = {
  header: {
    warehouseId: '',
    paperDocumentNumber: '',
  },
  petal: {
    receivingInfo: fromReceivingInfo(undefined),
  },
  lines: [createEmptyQuantityLine()],
  assetLines: [],
}

const DISCARD_CHANGES_TITLE_AR = 'إلغاء التغييرات غير المحفوظة'
const DISCARD_CHANGES_MESSAGE_AR =
  'لديك تغييرات غير محفوظة في هذا السند. سيؤدي الإلغاء إلى فقدان جميع البيانات التي أدخلتها. هل تريد المتابعة؟'
const CONFIRM_DISCARD_LABEL_AR = 'تأكيد الإلغاء'
const KEEP_EDITING_LABEL_AR = 'متابعة التحرير'

type ReceivingCapabilityGate = QuantityLineCapabilityGate | AssetLineCapabilityGate

/**
 * Ordinary Receiving never carries a client asset number: the institutional
 * number is server-owned and allocated at posting (target contract baseline,
 * Receiving detail). Only `assetNumber` is dropped here — serial numbers and
 * every other captured identity stay untouched, and Opening keeps its own
 * mapping because it may carry an existing institutional number.
 *
 * This page is the create-only "new receiving" route, so there is no draft or
 * historical identity that this could strip; an edit surface must not reuse it
 * blindly for that reason.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the pure mapper is exported for the focused wire-shape suite
export function toOrdinaryReceivingAssetLines(
  lines: readonly AssetLineValues[],
): AssetLineValues[] {
  return lines.map((line) => ({
    ...line,
    assetInputs: line.assetInputs.map((assetInput) => {
      const withoutAssetNumber = { ...assetInput }
      delete withoutAssetNumber.assetNumber
      return withoutAssetNumber
    }),
  }))
}

function retainEquivalentCapabilityGate<T extends ReceivingCapabilityGate>(
  currentGate: T,
  nextGate: T,
): T {
  if (currentGate.status === 'ready' && nextGate.status === 'ready') {
    return currentGate
  }
  if (
    currentGate.status !== 'ready' &&
    nextGate.status !== 'ready' &&
    currentGate.status === nextGate.status &&
    currentGate.messageAr === nextGate.messageAr
  ) {
    return currentGate
  }
  return nextGate
}

function combineCapabilityGates(
  quantityGate: QuantityLineCapabilityGate,
  assetGate: AssetLineCapabilityGate,
): ReceivingCapabilityGate {
  if (quantityGate.status === 'blocked') {
    return quantityGate
  }
  if (assetGate.status === 'blocked') {
    return assetGate
  }
  if (quantityGate.status === 'unverified') {
    return quantityGate
  }
  if (assetGate.status === 'unverified') {
    return assetGate
  }
  return { status: 'ready' }
}

/**
 * New receiving document form (e13-t05): the shared header spine (source
 * warehouse + paper number/year), the ReceivingInfo petal (supplier name and
 * optional invoice reference),
 * and the two shared line editors composed side by side — quantity lines
 * (price/batch/expiry features) and asset capture lines for Asset-kind
 * materials (one per-unit `AssetInput` row). A document may carry quantity
 * lines, asset lines, or both; the combined "at least one line" rule is the
 * only cross-container validation.
 *
 * Submission flattens header + merged lines + petal into a contract-typed
 * `CompleteDraftRequest` via `buildCompleteDraftRequest`, persists it through the
 * shared `complete-draft` mutation, writes the paper reference through its own
 * route, and navigates to the created document's detail page.
 */
export default function ReceivingDocumentFormPage() {
  const navigate = useNavigate()
  const createMutation = useCompleteDraftMutation()
  const [quantityCapabilityGate, setQuantityCapabilityGate] = useState<QuantityLineCapabilityGate>({
    status: 'ready',
  })
  const [assetCapabilityGate, setAssetCapabilityGate] = useState<AssetLineCapabilityGate>({
    status: 'ready',
  })
  const form = useForm<ReceivingDocumentFormValues>({
    resolver: zodResolver(receivingDocumentFormSchema) as Resolver<ReceivingDocumentFormValues>,
    defaultValues: DEFAULT_VALUES,
    mode: 'onChange',
  })
  const isSubmitting = form.formState.isSubmitting
  const capabilityGate = combineCapabilityGates(quantityCapabilityGate, assetCapabilityGate)
  const isCapabilityUnverified = capabilityGate.status !== 'ready'
  const saveDisabled = isSubmitting || isCapabilityUnverified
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
  const onQuantityCapabilityGateChange = useCallback((nextGate: QuantityLineCapabilityGate) => {
    setQuantityCapabilityGate((currentGate) =>
      retainEquivalentCapabilityGate(currentGate, nextGate),
    )
  }, [])
  const onAssetCapabilityGateChange = useCallback((nextGate: AssetLineCapabilityGate) => {
    setAssetCapabilityGate((currentGate) => retainEquivalentCapabilityGate(currentGate, nextGate))
  }, [])

  const goToCreatedDraft = (documentId: string) => {
    // The form is still dirty; the save/recovery owns this navigation.
    skipBlockRef.current = true
    navigate(ROUTE_PATHS.documentReceivingDetail.replace(':documentId', documentId))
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
    if (capabilityGate.status !== 'ready') {
      return
    }
    const { lines, assetLines } = form.getValues()
    if (lines.length + assetLines.length === 0) {
      void form.trigger().then(() => {
        form.setError('lines', { type: 'manual', message: 'أضف بنداً واحداً على الأقل.' })
      })
      return
    }
    form.clearErrors('lines')
    void form.handleSubmit(async (values) => {
      const request = buildCompleteDraftRequest<'Receiving'>({
        documentType: 'Receiving',
        header: values.header,
        lines: [
          ...toCompleteDraftLines(values.lines),
          ...toCompleteDraftAssetLines(toOrdinaryReceivingAssetLines(values.assetLines)),
        ],
        petals: { receivingInfo: toReceivingInfo(values.petal.receivingInfo) },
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
              toast.success({ title: 'تم إنشاء سند الاستلام.' })
              // The save owns this navigation; clear the guard so the detail
              // route is never held back by the unsaved-changes confirmation.
              skipBlockRef.current = true
              navigate(ROUTE_PATHS.documentReceivingDetail.replace(':documentId', document.id))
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
        title={ROUTE_METADATA.documentReceivingNew.labelAr}
        subtitle="سجّل استلاماً جديداً في مستودعك: بيانات المستند الورقي والمورد، ثم بنود المواد والأصول المستلمة."
      />
      <FormProvider {...form}>
        <form
          data-slot="receiving-document-form"
          onSubmit={onSubmit}
          noValidate
          className="grid gap-5"
        >
          <DocumentHeaderSection
            documentType="Receiving"
            warehouseSelector={warehouseSelector}
            petalSlot={<ReceivingPetalForm disabled={isSubmitting} />}
            disabled={isSubmitting}
          />
          <section
            data-slot="receiving-lines-section"
            aria-label="بنود الاستلام"
            className="grid gap-3 rounded-md border border-border p-4"
          >
            <h2 className="text-sm font-medium text-foreground">بنود الاستلام</h2>
            <QuantityLineEditor
              documentType="Receiving"
              warehouseId={headerWarehouseId || undefined}
              disabled={isSubmitting}
              capabilityValidation={useWarehouseCapabilityValidation}
              onCapabilityGateChange={onQuantityCapabilityGateChange}
            />
            <h3 className="border-t border-border pt-3 text-sm font-medium text-foreground">
              بنود الأصول (أصل ثابت لكل وحدة)
            </h3>
            <AssetLineEditor
              documentType="Receiving"
              warehouseId={headerWarehouseId || undefined}
              disabled={isSubmitting}
              namePrefix="assetLines"
              // Ordinary Receiving: the institutional number is server-owned
              // and allocated at posting, so the form never offers it.
              allowAssetNumber={false}
              capabilityValidation={useWarehouseCapabilityValidation}
              onCapabilityGateChange={onAssetCapabilityGateChange}
            />
          </section>
          {capabilityGate.status !== 'ready' ? (
            <p
              data-slot="receiving-capability-notice"
              role={capabilityGate.status === 'blocked' ? 'alert' : 'status'}
              aria-live="polite"
              className="rounded-md bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
            >
              {capabilityGate.messageAr}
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
          <div
            data-slot="receiving-form-actions"
            className="sticky bottom-0 z-20 border-t border-border bg-background px-1 py-3"
          >
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={saveDisabled} className="min-w-36">
                {isSubmitting ? 'جارٍ الحفظ...' : 'حفظ المسودة'}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => navigate(ROUTE_PATHS.documentReceiving)}
              >
                إلغاء
              </Button>
            </div>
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
