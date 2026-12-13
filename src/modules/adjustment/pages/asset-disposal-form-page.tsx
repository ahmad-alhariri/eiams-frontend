import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useRef, useState, type FormEvent } from 'react'
import {
  FormProvider,
  useForm,
  Controller,
  type DefaultValues,
  type Resolver,
} from 'react-hook-form'
import { useBlocker, useNavigate } from 'react-router'
import { z } from 'zod'

import { useDisposalEligibleAssetSelector } from '@/modules/adjustment/hooks/use-disposal-eligible-asset-selector'
import {
  DisposalPaperReferenceError,
  useCreateDisposalMutation,
} from '@/modules/adjustment/hooks/use-adjustment-queries'
import { useRoutePermission } from '@/modules/auth/hooks/use-permission'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import { ROUTE_PATHS } from '@/config/routes'
import { documentHeaderSchema } from '@/shared/documents/document-header-form'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { AsyncSelect } from '@/shared/ui/async-select'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Input } from '@/shared/ui/input'
import { Label } from '@/shared/ui/label'
import { Textarea } from '@/shared/ui/textarea'
import { normalizeApiError } from '@/shared/services/api-error'
import { toLatinDigits } from '@/shared/utils/arabic-numbers'

/**
 * Disposal adjustment form (e21-t08). D-ADJ-01 terminal flow:
 *
 * - exactly ONE asset, chosen ONLY from the server's disposal-eligible
 *   lookup (`GET /adjustments/disposal-eligible-assets`); free-text asset
 *   identities are never accepted, and the server refuses a request that
 *   carries two or more assets (`DISPOSALS_SINGLE_ASSET_REQUIRED`);
 * - the draft is created through the LIVE disposal endpoint
 *   (`POST /adjustments/disposals`) with the body `{ warehouseId, assetIds,
 *   reason }` — the client sends NO effect, because the SERVER derives the
 *   signed difference itself: −1 for an InStock asset, 0 for one that is
 *   already Issued or InCustody;
 * - the PAPER REFERENCE (the authorisation reference of the disposal) is
 *   collected here and written on the created draft through the shared
 *   document engine's own `paper-reference` route, because the live disposal
 *   endpoint binds no such field. A disposal is terminal and irreversible, so
 *   it must be auditable afterwards (F-33);
 * - the reason records the disposal authorization;
 * - the posted result is TERMINAL — the asset becomes Disposed and no
 *   reversal action ever exists for it.
 */

/**
 * The LIVE disposal endpoint's own bound on the reason
 * (`CreateDisposalCommandValidator`: `Reason … MaximumLength(200)`). It is NOT
 * the sibling adjustment draft's 500 — a reason the server would refuse with a
 * 400 must not be accepted here in the first place.
 */
const DISPOSAL_REASON_MAX = 200

/**
 * Matches the un-exported constant in `document-header-form.tsx`.
 */
const PAPER_DOCUMENT_NUMBER_MAX_LENGTH = 15

const DISCARD_CHANGES_TITLE_AR = 'إلغاء التغييرات غير المحفوظة'
const DISCARD_CHANGES_MESSAGE_AR =
  'لديك تغييرات غير محفوظة في هذا السند. سيؤدي الإلغاء إلى فقدان جميع البيانات التي أدخلتها. هل تريد المتابعة؟'
const CONFIRM_DISCARD_LABEL_AR = 'تأكيد الإلغاء'
const KEEP_EDITING_LABEL_AR = 'متابعة التحرير'

/**
 * The paper pair, taken from the SHARED document schema — the same Arabic
 * labels, the same pattern and the same year bounds every other document
 * form validates against. Reusing it is what keeps one paper-reference
 * vocabulary across the whole system instead of a second one here.
 */
const disposalPaperReferenceSchema = documentHeaderSchema.pick({
  paperDocumentNumber: true,
  paperDocumentYear: true,
})

const disposalFormSchema = disposalPaperReferenceSchema.extend({
  warehouseId: z.uuid('يجب اختيار مستودع صالح من القائمة.'),
  assetId: z.uuid('يجب اختيار أصل صالح من القائمة.'),
  reason: z
    .string()
    .trim()
    .min(1, 'سبب الإعدام مطلوب.')
    .max(DISPOSAL_REASON_MAX, `يجب ألا يتجاوز سبب الإعدام ${DISPOSAL_REASON_MAX} محرفاً.`),
})

type DisposalFormValues = z.infer<typeof disposalFormSchema>

export default function AssetDisposalFormPage() {
  const navigate = useNavigate()
  const canCreate = useRoutePermission('assetDisposalNew')
  const warehouseSelector = useScopedWarehouseSelector()
  const createMutation = useCreateDisposalMutation()

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="سند إعدام أصل"
        subtitle="إعدام أصل واحد بموجب محضر لجنة الفحص؛ الأصل يصبح مستبعدًا نهائيًا بعد الترحيل ولا يمكن عكس السند."
      />
      {canCreate ? (
        <AssetDisposalFormInner
          navigate={navigate}
          warehouseSelector={warehouseSelector}
          createMutation={createMutation}
        />
      ) : (
        <ContentCard title="غير مصرّح">
          <p role="alert" className="text-sm text-destructive">
            لا تملك صلاحية إنشاء سندات الإعدام؛ هذه العملية حصرية لمديري المستودعات.
          </p>
        </ContentCard>
      )}
    </div>
  )
}

function AssetDisposalFormInner({
  navigate,
  warehouseSelector,
  createMutation,
}: {
  navigate: ReturnType<typeof useNavigate>
  warehouseSelector: ReturnType<typeof useScopedWarehouseSelector>
  createMutation: ReturnType<typeof useCreateDisposalMutation>
}) {
  const [warehouseId, setWarehouseId] = useState('')
  const eligibleAssetSelector = useDisposalEligibleAssetSelector(warehouseId)

  const defaultValues = createDisposalDefaultValues()
  const form = useForm<DisposalFormValues>({
    resolver: zodResolver(disposalFormSchema) as Resolver<DisposalFormValues>,
    defaultValues,
    mode: 'onChange',
  })
  const isSubmitting = form.formState.isSubmitting || createMutation.isPending
  // Same unsaved-changes guard as the receiving/issue draft forms: every
  // in-app exit is intercepted while the disposal draft is dirty, and a
  // successful save releases the guard before navigating to the list.
  const isDirty = form.formState.isDirty
  const skipBlockRef = useRef(false)
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !skipBlockRef.current && isDirty && currentLocation.pathname !== nextLocation.pathname,
  )

  const onSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (createMutation.isPending) return
      void form.handleSubmit((values) => {
        // The LIVE disposal body: the warehouse, exactly ONE asset id and the
        // reason. No effect, no material, no lines, no rowVersion — the server
        // derives all of that and refuses anything else. The paper reference is
        // NOT in this body: the live endpoint binds no such field, so it is
        // written afterwards through the shared document engine's own route.
        createMutation.mutate(
          {
            request: {
              warehouseId: values.warehouseId,
              assetIds: [values.assetId],
              reason: values.reason,
            },
            paperReference: {
              paperDocumentNumber: values.paperDocumentNumber,
              paperDocumentYear: values.paperDocumentYear,
            },
          },
          {
            onSuccess: () => {
              // The save owns this navigation; release the guard so the list
              // route is not held back by the unsaved-changes confirmation.
              skipBlockRef.current = true
              void navigate(ROUTE_PATHS.adjustments)
            },
          },
        )
      })(event)
    },
    [createMutation, form, navigate],
  )

  return (
    <FormProvider {...form}>
      <form data-slot="disposal-form" onSubmit={onSubmit} noValidate className="grid gap-5">
        <ContentCard title="بيانات الإعدام">
          <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="disposal-warehouse">المستودع</Label>
              <Controller
                control={form.control}
                name="warehouseId"
                render={({ field }) => (
                  <AsyncSelect
                    value={field.value || null}
                    onValueChange={(value) => {
                      field.onChange(value ?? '')
                      setWarehouseId(value ?? '')
                      form.setValue('assetId', '', { shouldValidate: false })
                    }}
                    loadOptions={warehouseSelector.loadOptions}
                    disabled={!warehouseSelector.scopeReady || isSubmitting}
                    placeholder="اختر المستودع..."
                    inputProps={{ id: 'disposal-warehouse', 'aria-label': 'مستودع الإعدام' }}
                  />
                )}
              />
              {form.formState.errors.warehouseId ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.warehouseId.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="disposal-asset">الأصل المستبعد</Label>
              <Controller
                control={form.control}
                name="assetId"
                render={({ field }) => (
                  <AsyncSelect
                    key={warehouseId}
                    value={field.value || null}
                    onValueChange={(value) => field.onChange(value ?? '')}
                    loadOptions={eligibleAssetSelector.loadOptions}
                    disabled={!eligibleAssetSelector.scopeReady || isSubmitting}
                    placeholder={
                      warehouseId === '' ? 'اختر المستودع أولًا...' : 'ابحث برقم الأصل...'
                    }
                    emptyMessage="لا توجد أصول مؤهلة مطابقة في هذا المستودع."
                    errorMessage="تعذّر البحث في الأصول المؤهلة للإعدام. حاول مرة أخرى."
                    inputProps={{ id: 'disposal-asset', 'aria-label': 'الأصل المستبعد' }}
                  />
                )}
              />
              {form.formState.errors.assetId ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.assetId.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="disposal-paper-number">رقم المستند الورقي</Label>
              <Controller
                control={form.control}
                name="paperDocumentNumber"
                render={({ field }) => (
                  <Input
                    id="disposal-paper-number"
                    dir="ltr"
                    maxLength={PAPER_DOCUMENT_NUMBER_MAX_LENGTH}
                    placeholder="مثال: 2024/000123"
                    value={field.value ?? ''}
                    onChange={(event) => field.onChange(toLatinDigits(event.target.value))}
                    onBlur={field.onBlur}
                    disabled={isSubmitting}
                    aria-invalid={form.formState.errors.paperDocumentNumber ? true : undefined}
                  />
                )}
              />
              {form.formState.errors.paperDocumentNumber ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.paperDocumentNumber.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="disposal-paper-year">السنة الورقية</Label>
              <Controller
                control={form.control}
                name="paperDocumentYear"
                render={({ field }) => (
                  <Input
                    id="disposal-paper-year"
                    dir="ltr"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="مثال: 2026"
                    value={field.value === undefined ? '' : String(field.value)}
                    onChange={(event) => {
                      // Normalise Arabic-Indic digits before stripping, so
                      // typing ٢٠٢٦ keeps the input instead of erasing it.
                      const digits = toLatinDigits(event.target.value)
                        .replace(/\D/g, '')
                        .slice(0, 4)
                      field.onChange(digits === '' ? undefined : Number(digits))
                    }}
                    disabled={isSubmitting}
                    aria-invalid={form.formState.errors.paperDocumentYear ? true : undefined}
                  />
                )}
              />
              {form.formState.errors.paperDocumentYear ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.paperDocumentYear.message}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-2 sm:col-span-2">
              <Label htmlFor="disposal-reason">سبب الإعدام ومرجع المحضر</Label>
              <Textarea
                id="disposal-reason"
                rows={3}
                {...form.register('reason')}
                disabled={isSubmitting}
                placeholder="مثال: إعدام أصل تالف بموجب محضر لجنة الفحص رقم ..."
                aria-invalid={form.formState.errors.reason ? true : undefined}
              />
              {form.formState.errors.reason ? (
                <p role="alert" className="text-sm text-destructive">
                  {form.formState.errors.reason.message}
                </p>
              ) : null}
            </div>
          </div>
        </ContentCard>

        <p className="rounded-md bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          أثر السند يحدّده الخادم وحده: ‎-١‎ للأصل الموجود في المخزون، و‎٠‎ للأصل المصروف أو المحتفظ
          به في العهدة. لا يرسل النموذج أي كمية، ولا يمكن إعداد أكثر من أصل في السند نفسه، والترحيل
          نهائي.
        </p>

        <p className="rounded-md bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          رقم المستند الورقي هو مرجع محضر الإعدام؛ يُحفظ على المسودة فور إنشائها ليكون السند قابلاً
          للتدقيق بعد الترحيل النهائي.
        </p>

        {createMutation.error !== null ? (
          <p role="alert" className="text-sm text-destructive">
            {/* The server's own code decides the wording: an asset that is no
                longer eligible, a second asset in the same draft and a
                forbidden scope each name themselves instead of collapsing into
                one generic sentence. A failed PAPER-REFERENCE write is the one
                failure the client itself classifies: the draft exists, only its
                audit trail is missing. */}
            {createMutation.error instanceof DisposalPaperReferenceError
              ? createMutation.error.message
              : normalizeApiError(createMutation.error).titleAr}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={isSubmitting} className="min-w-36">
            {isSubmitting ? 'جارٍ الحفظ...' : 'حفظ مسودة الإعدام'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={isSubmitting}
            onClick={() => void navigate(ROUTE_PATHS.adjustments)}
          >
            إلغاء
          </Button>
        </div>
      </form>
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
    </FormProvider>
  )
}

function createDisposalDefaultValues(): DefaultValues<DisposalFormValues> {
  return {
    warehouseId: '',
    assetId: '',
    reason: '',
    paperDocumentNumber: '',
    // The paper year starts EMPTY: the shared schema requires a number
    // between its own bounds, and an empty year must fail validation instead
    // of pre-filling a value the user never chose.
  }
}
