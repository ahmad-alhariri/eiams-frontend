import { IconAlertCircle } from '@tabler/icons-react'
import { useCallback, useMemo } from 'react'
import { useFormContext } from 'react-hook-form'

import {
  TRANSFER_REASON_MAX_LENGTH,
  type TransferPetalContainer,
} from '@/modules/transfer/schemas/transfer-info.schema'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import { useTransferDestinationsQuery } from '@/shared/documents/use-document-queries'
import type { TransferDestinationResponse } from '@/shared/documents/types/document-wire.types'
import type { Warehouse } from '@/modules/warehouse/types/warehouse.types'
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from '@/shared/forms/form'
import { filterOptionsByLabel } from '@/shared/selectors/selector-adapter'
import { AsyncSelect, type AsyncSelectOption } from '@/shared/ui/async-select'
import { Button } from '@/shared/ui/button'
import { Textarea } from '@/shared/ui/textarea'

interface DestinationSelectorControlProps {
  /**
   * The Transfer document being edited. When present the picker reads the
   * document-scoped, server-authorized destination list instead of the
   * general warehouse list.
   */
  documentId: string | undefined
  /** The source warehouse id; the scoped creation-mode list excludes it. */
  sourceWarehouseId: string | undefined
  value: string
  disabled: boolean
  onValueChange: (destinationWarehouseId: string | null) => void
  /**
   * Pre-resolved option for a seeded destination id (the Draft detail editor
   * knows the warehouse name through its single-record read). Threaded to the
   * document-scoped picker only: the creation-mode picker has no seeded
   * document value to resolve.
   */
  initialOption?: AsyncSelectOption<TransferDestinationResponse> | null | undefined
}

/**
 * Destination-warehouse picker.
 *
 * The server owns the destination rule: for an existing Transfer document the
 * allowed destinations are the active same-site siblings of the source
 * warehouse, excluding the source itself
 * (`GET /warehouse-documents/{documentId}/transfer-destinations`). The client
 * renders exactly what that endpoint returns and never re-filters it, so a
 * server regression stays visible instead of being masked here.
 *
 * Only a brand-new draft has no document id yet; there the scoped warehouse
 * selector remains the sole available source and keeps its local source
 * exclusion.
 */
function DestinationSelectorControl({
  documentId,
  sourceWarehouseId,
  value,
  disabled,
  onValueChange,
  initialOption,
}: DestinationSelectorControlProps) {
  const { formItemId } = useFormField()

  return documentId === undefined ? (
    <ScopedWarehouseDestinationSelector
      inputId={formItemId}
      sourceWarehouseId={sourceWarehouseId}
      value={value}
      disabled={disabled}
      onValueChange={onValueChange}
    />
  ) : (
    <DocumentDestinationSelector
      documentId={documentId}
      inputId={formItemId}
      value={value}
      disabled={disabled}
      onValueChange={onValueChange}
      initialOption={initialOption}
    />
  )
}

interface DestinationSelectorProps {
  inputId: string
  value: string
  disabled: boolean
  onValueChange: (destinationWarehouseId: string | null) => void
}

/**
 * Creation mode: the document does not exist yet, so the document-scoped
 * endpoint cannot be called. Uses the shared scoped selector and filters out
 * the source warehouse client-side.
 */
function ScopedWarehouseDestinationSelector({
  inputId,
  sourceWarehouseId,
  value,
  disabled,
  onValueChange,
}: DestinationSelectorProps & { sourceWarehouseId: string | undefined }) {
  const selector = useScopedWarehouseSelector()

  return (
    <AsyncSelect<Warehouse>
      value={value === '' ? null : value}
      loadOptions={async (query) => {
        const options = await selector.loadOptions(query)
        return options.filter((option) => option.value !== sourceWarehouseId)
      }}
      onValueChange={onValueChange}
      disabled={disabled || !selector.scopeReady}
      inputProps={{
        id: inputId,
        'aria-label': 'مستودع الوجهة',
      }}
      placeholder={selector.scopeReady ? 'ابحث عن مستودع الوجهة...' : 'بانتظار اختيار النطاق...'}
      emptyMessage="لا توجد مستودعات نشطة مطابقة ضمن نطاقك."
      errorMessage="تعذر البحث عن المستودعات ضمن نطاقك."
    />
  )
}

/**
 * Document mode: the destination list the server authorizes for this Transfer
 * document. A failed read shows the Arabic error with a retry; it never falls
 * back to the general warehouse list.
 */
function DocumentDestinationSelector({
  documentId,
  inputId,
  value,
  disabled,
  onValueChange,
  initialOption,
}: DestinationSelectorProps & {
  documentId: string
  initialOption?: AsyncSelectOption<TransferDestinationResponse> | null | undefined
}) {
  const destinationsQuery = useTransferDestinationsQuery(documentId)

  const options = useMemo<AsyncSelectOption<TransferDestinationResponse>[]>(
    () =>
      (destinationsQuery.data ?? []).map((destination) => ({
        value: destination.id,
        label: destination.name,
        payload: destination,
      })),
    [destinationsQuery.data],
  )
  // The endpoint answers the whole list (no server-side search), so the
  // loader only narrows the already-authorized records locally.
  const loadOptions = useCallback(
    async (query: string) => filterOptionsByLabel(options, query),
    [options],
  )

  if (destinationsQuery.isError) {
    return (
      <div
        role="alert"
        className="flex flex-col items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive"
      >
        <span className="flex items-start gap-2">
          <IconAlertCircle aria-hidden className="mt-0.5 shrink-0" />
          <span>تعذر تحميل مستودعات الوجهة المتاحة.</span>
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void destinationsQuery.refetch()}
        >
          إعادة المحاولة
        </Button>
      </div>
    )
  }

  return (
    <AsyncSelect<TransferDestinationResponse>
      value={value === '' ? null : value}
      initialOption={initialOption ?? null}
      loadOptions={loadOptions}
      onValueChange={onValueChange}
      // Local filtering starts immediately; the control stays disabled until
      // the document read settles so the first loader pass sees the options.
      minQueryLength={0}
      disabled={disabled || destinationsQuery.isPending}
      inputProps={{
        id: inputId,
        'aria-label': 'مستودع الوجهة',
      }}
      placeholder={
        destinationsQuery.isPending ? 'جارٍ تحميل مستودعات الوجهة...' : 'ابحث عن مستودع الوجهة...'
      }
      emptyMessage="لا توجد مستودعات نشطة مطابقة ضمن نطاقك."
      errorMessage="تعذر البحث عن المستودعات ضمن نطاقك."
    />
  )
}

export interface TransferDestinationSectionProps {
  /**
   * The form's source warehouse id (`header.warehouseId`). Excluded from the
   * destination options in creation mode.
   */
  sourceWarehouseId: string | undefined
  /**
   * The Transfer document being edited. When provided, the destination picker
   * consumes `GET /warehouse-documents/{documentId}/transfer-destinations`
   * (server-authorized same-site siblings, source excluded by the server)
   * instead of `GET /warehouses`. Omitted while creating a new draft, where no
   * document id exists yet.
   */
  documentId?: string | undefined
  /**
   * Pre-resolved option for a seeded destination id: the detail editor passes
   * `{ value: destinationWarehouseId, label: <resolved warehouse name> }` so a
   * deep-linked destination renders its name instead of the raw UUID while the
   * document-scoped list loads (N-01).
   */
  initialOption?: AsyncSelectOption<TransferDestinationResponse> | null | undefined
  /** Disables every editable control; the controls stay registered. */
  disabled?: boolean
}

/**
 * TransferInfo petal editor (e17-t03). Registers the destination warehouse
 * capture and the transfer reason under the page's `petal.transferInfo.*`
 * name prefix. The live petal carries the destination warehouse as an ID
 * (`TransferDraftDetails`), so there is no display-name sibling to capture.
 *
 * RHF contract: reads and writes the page's form context through
 * useFormContext — pages compose the spine group, this petal group, and the
 * lines group into one wider form.
 */
export function TransferDestinationSection({
  sourceWarehouseId,
  documentId,
  initialOption,
  disabled = false,
}: TransferDestinationSectionProps) {
  const form = useFormContext<TransferPetalContainer>()

  return (
    <fieldset
      data-slot="transfer-destination-section"
      disabled={disabled}
      className="grid gap-5 rounded-md border border-border p-4"
    >
      <legend className="px-1 text-sm font-medium text-foreground">جهة التحويل</legend>
      <div className="grid gap-5 md:grid-cols-2">
        <FormField
          control={form.control}
          name="petal.transferInfo.destinationWarehouseId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>مستودع الوجهة</FormLabel>
              <DestinationSelectorControl
                documentId={documentId}
                sourceWarehouseId={sourceWarehouseId}
                value={field.value}
                disabled={disabled}
                initialOption={initialOption}
                onValueChange={(destinationWarehouseId) => {
                  field.onChange(destinationWarehouseId ?? '')
                }}
              />
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="petal.transferInfo.transferReason"
          render={({ field }) => (
            <FormItem>
              <FormLabel>سبب التحويل</FormLabel>
              {/* `FormControl` puts the field id on the control, so the label's
                  `for` points at the textarea the user actually types in. */}
              <FormControl>
                <Textarea
                  {...field}
                  rows={2}
                  maxLength={TRANSFER_REASON_MAX_LENGTH}
                  placeholder="سبب تحويل المواد..."
                  aria-label="سبب التحويل"
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
    </fieldset>
  )
}
