import { IconPlus, IconTrash } from '@tabler/icons-react'
import { useEffect, useMemo, useState } from 'react'
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form'

import { useScopedMaterialSelector } from '@/shared/scopes/use-scoped-material-selector'
import {
  UNBOUND_CAPABILITY_VALIDATOR,
  type CapabilityValidatorBinding,
  type CapabilityValidationVerdict,
} from '@/shared/documents/document-policy-gates'
import {
  createEmptyAssetInput,
  createEmptyAssetLine,
  isAssetMaterial,
  type AssetLineDocumentType,
  type AssetLinesContainer,
  type AssetLineValues,
} from '@/shared/documents/schemas/document-lines.schemas'
import {
  SerialCaptureField,
  serialsOfOtherLines,
  serialsOfUnits,
  type SerialCaptureResult,
} from '@/shared/documents/components/serial-capture-field'
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from '@/shared/forms/form'
import type { OptionLoader } from '@/shared/selectors/selector-adapter'
import { AsyncSelect, type AsyncSelectOption } from '@/shared/ui/async-select'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { CapabilityOperation } from '@/shared/types/warehouse.wire-types'
import type { Material } from '@/shared/types/catalog.wire-types'
import { formatNumber, toArabicDigits } from '@/shared/utils/arabic-numbers'

// The editor is a component file by contract; its schema and draft mapper live
// in ../schemas/document-lines.schemas.ts (e12-t05).

/**
 * Form shape the editor reads: the `lines` group a dedicated asset-capture
 * page carries, plus the `assetLines` group mixed-document pages compose so
 * quantity and asset editors coexist in one form.
 */
type AssetLineFieldValues = AssetLinesContainer & { assetLines: AssetLineValues[] }
type AssetLineFieldName = keyof AssetLineFieldValues & string

export interface AssetLineEditorProps {
  /** Only document types that register new asset records (Receiving | Opening). */
  documentType: AssetLineDocumentType
  warehouseId: string | undefined
  disabled?: boolean
  /**
   * Whether the per-unit cards offer the internal asset-number input.
   * True by DEFAULT: Opening (and import) may carry an existing institutional
   * number under the approved uniqueness rule. Ordinary Receiving passes
   * false because the institutional number is server-owned and allocated at
   * posting, so the form must neither offer nor send a client value (target
   * contract baseline, Receiving detail).
   */
  allowAssetNumber?: boolean
  /**
   * Form-group name the editor's FieldArray reads. Pages that compose the
   * quantity and asset editors side by side pass a distinct group (e.g.
   * `assetLines`) so the two `lines`-shaped containers coexist in one form.
   */
  namePrefix?: AssetLineFieldName
  /**
   * Optional aggregate of selected-asset capability checks. Pages that must
   * block persistence can consume this without reconstructing the shared
   * warehouse capability lookup or the Opening → Receiving operation mapping.
   */
  onCapabilityGateChange?: (gate: AssetLineCapabilityGate) => void
  /**
   * Optional factory binding the editor to the session's capability validator.
   * The factory is invoked once per render with the document's warehouseId, so a
   * caller that passes one must pass it on EVERY render (hooks contract); the
   * production binding is the module hook the page injects. When omitted the
   * editor binds the explicit unbound fallback — a neutral `unknown` verdict
   * that never blocks (bare/test mounts only).
   */
  capabilityValidation?: (warehouseId: string | undefined) => CapabilityValidatorBinding
}

/** Aggregate capability state for the currently selected asset-line materials. */
export type AssetLineCapabilityGate =
  | { status: 'ready' }
  | { status: 'blocked'; messageAr: string; reason?: string }
  | { status: 'unverified'; messageAr: string; reason?: string }

/** Mirrors `assetInputSchema` limits for the character counters. */
const ASSET_NUMBER_MAX_LENGTH = 100
const SERIAL_NUMBER_MAX_LENGTH = 200

/** Capability operations follow the document operation, including Opening. */
function capabilityOperationFor(documentType: AssetLineDocumentType): CapabilityOperation {
  return documentType
}

function capabilityGateForLines(
  lines: readonly Partial<AssetLineValues>[],
  operation: CapabilityOperation,
  validates: (
    domainId: string | undefined,
    operation: CapabilityOperation,
  ) => CapabilityValidationVerdict,
): AssetLineCapabilityGate {
  let hasUnverifiedLine = false

  for (const line of lines) {
    if ((line.materialId ?? '') === '') {
      continue
    }
    const capability = validates(line.materialDomainId, operation)
    if (capability.status === 'blocked') {
      return capability
    }
    if (capability.status === 'unknown') {
      hasUnverifiedLine = true
    }
  }

  return hasUnverifiedLine
    ? {
        status: 'unverified',
        messageAr: 'يتعذر حفظ المسودة قبل التحقق من قدرة المستودع لكل مادة مختارة.',
      }
    : { status: 'ready' }
}

interface MaterialSelectorControlProps {
  disabled: boolean
  loadOptions: OptionLoader<Material>
  onValueChange: (value: string | null, option: AsyncSelectOption<Material> | undefined) => void
  scopeReady: boolean
  value: string
}

/**
 * AsyncSelect wiring the shared FormItem owns: the combobox inputs a raw id
 * and aria attributes itself, so the control wires them from `useFormField()`
 * instead of going through FormControl's cloneElement.
 */
function MaterialSelectorControl({
  disabled,
  loadOptions,
  onValueChange,
  scopeReady,
  value,
}: MaterialSelectorControlProps) {
  const { error, formDescriptionId, formItemId, formMessageId, required } = useFormField()
  return (
    <AsyncSelect<Material>
      value={value === '' ? null : value}
      loadOptions={loadOptions}
      onValueChange={onValueChange}
      disabled={disabled || !scopeReady}
      inputProps={{
        id: formItemId,
        'aria-invalid': error ? true : undefined,
        'aria-required': required || undefined,
        'aria-describedby':
          [formDescriptionId, error ? formMessageId : ''].filter(Boolean).join(' ') || undefined,
      }}
      minQueryLength={0}
      placeholder={scopeReady ? 'ابحث بالاسم أو الرمز...' : 'بانتظار اختيار النطاق...'}
      emptyMessage="لا توجد مواد أصول نشطة مطابقة ضمن نطاقك. ابحث بالاسم أو الرمز."
      errorMessage="تعذر البحث عن مواد الأصول ضمن نطاقك."
    />
  )
}

interface AssetUnitCardProps {
  allowAssetNumber: boolean
  disabled: boolean
  lineIndex: number
  namePrefix: AssetLineFieldName
  unitIndex: number
  onRemove: () => void
}

/**
 * One per-unit sub-card inside an asset line: the optional `AssetInput`
 * identifiers the wire can actually carry (the manufacturer serial, plus the
 * internal asset number only when the page allows one) and the remove-unit
 * action. Every control is a FormField with Arabic labels and inline errors;
 * ltr text inputs for the identifiers.
 *
 * Acquisition date and warranty expiry are deliberately not rendered: the
 * live `AssetInput` contract has no slot for them, so collecting them would
 * silently discard the values. They stay hidden until that contract carries
 * matching fields (see the contract-gap note in document-lines.schemas.ts).
 */
function AssetUnitCard({
  allowAssetNumber,
  disabled,
  lineIndex,
  namePrefix,
  unitIndex,
  onRemove,
}: AssetUnitCardProps) {
  const { control } = useFormContext<AssetLineFieldValues>()
  const basePath = `${namePrefix}.${lineIndex}.assetInputs.${unitIndex}` as const
  return (
    <fieldset
      data-slot="asset-unit-card"
      disabled={disabled}
      className="grid gap-3 rounded-lg border border-dashed border-border p-3"
    >
      <legend className="px-1 text-sm font-medium text-foreground">
        الوحدة {toArabicDigits(unitIndex + 1)}
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {allowAssetNumber ? (
          <FormField
            control={control}
            name={`${basePath}.assetNumber`}
            render={({ field: assetNumberField, fieldState }) => (
              <FormItem>
                <FormLabel>رقم الأصل (اختياري)</FormLabel>
                <FormControl>
                  <Input
                    dir="ltr"
                    className="text-start"
                    placeholder="رقم الأصل الداخلي (اختياري — يُمنح آلياً عند الترحيل)"
                    aria-invalid={fieldState.invalid || undefined}
                    value={assetNumberField.value ?? ''}
                    onChange={assetNumberField.onChange}
                  />
                </FormControl>
                <FormDescription>
                  الحروف: {toArabicDigits((assetNumberField.value ?? '').length)}/
                  {toArabicDigits(ASSET_NUMBER_MAX_LENGTH)}
                </FormDescription>
                <p className="text-xs text-muted-foreground">
                  رقم الأصل الداخلي فريد ولا يُعاد استخدامه بعد إلغاء التسجيل؛ لإعادة إدخال الجهاز
                  نفسه، استخدم رقمًا داخليًا جديدًا، ويمكن إبقاء رقمه التسلسلي المصنعي.
                </p>
                <FormMessage />
              </FormItem>
            )}
          />
        ) : null}
        <FormField
          control={control}
          name={`${basePath}.serialNumber`}
          render={({ field: serialField, fieldState }) => (
            <FormItem>
              <FormLabel>الرقم التسلسلي (اختياري)</FormLabel>
              <FormControl>
                <Input
                  dir="ltr"
                  className="text-start"
                  placeholder="الرقم التسلسلي للجهة المصنعة"
                  aria-invalid={fieldState.invalid || undefined}
                  value={serialField.value ?? ''}
                  onChange={serialField.onChange}
                />
              </FormControl>
              <FormDescription>
                الحروف: {toArabicDigits((serialField.value ?? '').length)}/
                {toArabicDigits(SERIAL_NUMBER_MAX_LENGTH)}
              </FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        {/* تاريخ الحصول وانتهاء الضمان مخفيان لأن عقد AssetInput الحالي لا يحمل
            حقلين لهما؛ تُعرض حقول إدخالهما فقط حين يتوسع العقد لهما (فجوة العقد)،
            فجمعهما الآن يُهدر القيم بصمت عند الحفظ. */}
      </div>
      <Button
        type="button"
        variant="ghost"
        className="justify-self-start text-destructive hover:text-destructive"
        aria-label={`حذف الوحدة ${toArabicDigits(unitIndex + 1)} من البند ${toArabicDigits(lineIndex + 1)}`}
        disabled={disabled}
        onClick={onRemove}
      >
        <IconTrash aria-hidden data-icon="inline-start" />
        حذف الوحدة
      </Button>
    </fieldset>
  )
}

interface AssetLineRowProps {
  allowAssetNumber: boolean
  disabled: boolean
  index: number
  loadMaterials: OptionLoader<Material>
  namePrefix: AssetLineFieldName
  onRemove: () => void
  operation: CapabilityOperation
  /** Serials already captured by the other lines of the same document. */
  otherUsedSerials: readonly string[]
  scopeReady: boolean
  validates: (
    domainId: string | undefined,
    operation: CapabilityOperation,
  ) => CapabilityValidationVerdict
}

/**
 * One editable asset line card. Material selection snapshots the display
 * fields, seeds one empty unit, and rejects any non-Asset material selection
 * with an inline Arabic error (defensive: the loader already filters to
 * `materialKind === 'Asset'`, mirroring the complement of the quantity
 * editor). Adding/removing units derives the line quantity — the read-only
 * count the contract maps to `quantity` + one `AssetInput` per unit.
 */
function AssetLineRow({
  allowAssetNumber,
  disabled,
  index,
  loadMaterials,
  namePrefix,
  onRemove,
  operation,
  otherUsedSerials,
  scopeReady,
  validates,
}: AssetLineRowProps) {
  const { control, getValues, setValue, setError, clearErrors } =
    useFormContext<AssetLineFieldValues>()
  const line = (useWatch({ control, name: `${namePrefix}.${index}` }) ??
    {}) as Partial<AssetLineValues>
  const linePath = `${namePrefix}.${index}` as const
  const [serialCaptureText, setSerialCaptureText] = useState('')

  const assetInputs = line.assetInputs ?? []
  const quantity = line.quantity ?? assetInputs.length
  const capability = validates(line.materialDomainId, operation)

  const handleMaterialChange = (
    nextValue: string | null,
    option: AsyncSelectOption<Material> | undefined,
    onMaterialIdChange: (value: string) => void,
  ) => {
    const payload = option?.payload
    if (
      option !== undefined &&
      option !== null &&
      payload !== undefined &&
      !isAssetMaterial(payload)
    ) {
      onMaterialIdChange('')
      setError(`${linePath}.materialId`, {
        type: 'manual',
        message: 'يجب اختيار مادة من نوع أصل لهذا البند.',
      })
      return
    }
    clearErrors(`${linePath}.materialId`)
    onMaterialIdChange(nextValue ?? '')
    // Everything below is DERIVED from the payload. The optional chain on
    // `option?.payload` stops at `payload`, so an option carrying no
    // domain/unit reference used to THROW here and abort the rest of the
    // handler — skipping the quantity/asset seed and leaving the asset line
    // posting quantity 0.
    if (payload === undefined) {
      setValue(`${linePath}.materialNameAr`, '')
      setValue(`${linePath}.materialDomainId`, '')
      setValue(`${linePath}.baseUnitId`, '')
      setValue(`${linePath}.baseUnitNameAr`, '')
      return
    }
    setValue(`${linePath}.materialNameAr`, payload.nameAr)
    // Flat pairs on the material record: `materialDomainId`/`materialDomainName`
    // are the derived domain pair and `baseUnitId`/`baseUnitSymbol` the
    // material's own base unit. The retired nested `materialDomain` / `unit`
    // references are not on this projection.
    setValue(`${linePath}.materialDomainId`, payload.materialDomainId)
    setValue(`${linePath}.baseUnitId`, payload.baseUnitId)
    setValue(`${linePath}.baseUnitNameAr`, payload.baseUnitSymbol)
    setValue(`${linePath}.assetInputs`, [createEmptyAssetInput()])
    setValue(`${linePath}.quantity`, 1)
  }

  const addUnit = () => {
    const current = getValues(`${linePath}.assetInputs`) ?? []
    setValue(`${linePath}.assetInputs`, [...current, createEmptyAssetInput()])
    setValue(`${linePath}.quantity`, current.length + 1)
  }

  const removeUnit = (unitIndex: number) => {
    const current = getValues(`${linePath}.assetInputs`) ?? []
    const remaining = current.filter((_unit, itemIndex) => itemIndex !== unitIndex)
    setValue(`${linePath}.assetInputs`, remaining)
    setValue(`${linePath}.quantity`, remaining.length)
  }

  /**
   * Bulk serial capture: every accepted serial becomes ONE new unit carrying
   * that serial, existing captured units keep their values, and the read-only
   * quantity follows the new unit count (assetLineSchema requires the two to
   * agree). The asset number stays empty — the server allocates it at post.
   * Refused entries stay in the capture text with their reasons: clearing it
   * erased the evidence and left the summary claiming nothing was refused,
   * and kept only the accepted serials re-appliable.
   */
  const applySerialCapture = ({ serials, rejected }: SerialCaptureResult) => {
    const current = getValues(`${linePath}.assetInputs`) ?? []
    // Units that captured nothing (the blank row seeded on material selection)
    // would otherwise stay behind as a phantom unit without a serial.
    const kept = current.filter((unit) =>
      Object.values(unit).some((value) => value !== undefined && value !== ''),
    )
    const next = [...kept, ...serials.map((serialNumber) => ({ serialNumber }))]
    setValue(`${linePath}.assetInputs`, next)
    setValue(`${linePath}.quantity`, next.length)
    setSerialCaptureText(rejected.map((entry) => entry.value).join('\n'))
  }

  return (
    <fieldset
      data-slot="asset-line-row"
      disabled={disabled}
      className="grid gap-3 rounded-md border border-border p-4"
    >
      <legend className="px-1 text-sm font-medium text-foreground">
        بند الأصول {toArabicDigits(index + 1)}
      </legend>
      <FormField
        control={control}
        name={`${linePath}.materialId`}
        render={({ field: materialField }) => (
          <FormItem>
            <FormLabel>المادة (أصل)</FormLabel>
            <MaterialSelectorControl
              value={materialField.value}
              onValueChange={(nextValue, option) =>
                handleMaterialChange(nextValue, option, materialField.onChange)
              }
              loadOptions={loadMaterials}
              scopeReady={scopeReady}
              disabled={disabled}
            />
            <FormMessage />
          </FormItem>
        )}
      />
      <div
        data-slot="asset-line-quantity"
        className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
      >
        <span className="text-muted-foreground">الكمية (تُحتسب بعدد وحدات الأصل)</span>
        <span data-slot="asset-line-quantity-value" className="font-medium text-foreground">
          {formatNumber(quantity)}{' '}
          {line.baseUnitNameAr !== undefined && line.baseUnitNameAr !== ''
            ? line.baseUnitNameAr
            : 'وحدة'}
        </span>
      </div>
      {assetInputs.length > 0 ? (
        <div className="grid gap-2">
          {assetInputs.map((_unit, unitIndex) => (
            <AssetUnitCard
              key={`${unitIndex}-${line.lineId ?? 'new'}`}
              allowAssetNumber={allowAssetNumber}
              lineIndex={index}
              namePrefix={namePrefix}
              unitIndex={unitIndex}
              disabled={disabled}
              onRemove={() => removeUnit(unitIndex)}
            />
          ))}
        </div>
      ) : null}
      <SerialCaptureField
        value={serialCaptureText}
        alreadyUsed={otherUsedSerials}
        usedOnThisLine={serialsOfUnits(assetInputs)}
        disabled={disabled}
        onValueChange={setSerialCaptureText}
        onApply={applySerialCapture}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          aria-label={`إضافة وحدة/أصل إلى البند ${toArabicDigits(index + 1)}`}
          disabled={disabled}
          onClick={addUnit}
        >
          <IconPlus aria-hidden data-icon="inline-start" />
          إضافة وحدة/أصل
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          aria-label={`إزالة البند ${toArabicDigits(index + 1)}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <IconTrash aria-hidden data-icon="inline-start" />
          إزالة البند
        </Button>
      </div>
      {capability.status === 'blocked' ? (
        <p role="alert" className="text-sm text-destructive">
          {capability.messageAr}
        </p>
      ) : capability.status === 'unknown' && (line.materialDomainId ?? '') !== '' ? (
        <p className="text-sm text-muted-foreground">
          التحقق من قدرة المستودع يتطلب اختيار المستودع ضمن قسم رأس السند.
        </p>
      ) : null}
    </fieldset>
  )
}

/**
 * The shared asset-line capture editor (e12-t05): the page-owned `lines`
 * FieldArray of Asset-kind material rows, where each line is one per-unit
 * `AssetInput` capture (D-MAT-01 fixed assets). The material search includes
 * Asset materials (via the `useScopedMaterialSelector(true)` opt-in) and the
 * loaders filter to `materialKind === 'Asset'`, complementing the quantity
 * editor; non-asset selections are rejected defensively with an inline Arabic
 * error. Adding/removing unit cards derives the line quantity displayed
 * read-only — asset lines are base-unit counted and never offer unit
 * conversion (`unitId`/`conversionId` stay absent).
 *
 * RHF contract: the editor reads the page's form context through the
 * `namePrefix` group (default `lines`), mirroring {@link AssetLinesContainer};
 * pages compose `assetLinesSchema` into their resolver, pass `documentType`
 * and the header `warehouseId` for capability hints, and flatten the lines
 * through `toAssetLineInputs` into `buildDraftRequest`. Mixed-document pages
 * (quantity + asset lines in one form) pass `namePrefix="assetLines"` so the
 * two `lines`-shaped containers coexist. The server allocates a missing
 * institutional asset number at POST, so drafts accept rows with empty asset
 * numbers. Ordinary Receiving opts the input out (`allowAssetNumber={false}`):
 * the number is server-owned there and the client must not send one; Opening
 * keeps the input because it may carry an existing institutional number.
 */
export function AssetLineEditor({
  allowAssetNumber = true,
  capabilityValidation,
  documentType,
  warehouseId,
  disabled = false,
  namePrefix = 'lines',
  onCapabilityGateChange,
}: AssetLineEditorProps) {
  const { control, formState } = useFormContext<AssetLineFieldValues>()
  const { fields, append, remove } = useFieldArray<AssetLineFieldValues, AssetLineFieldName>({
    control,
    name: namePrefix,
  })
  const materialSelector = useScopedMaterialSelector(true)
  const { loadOptions: loadAllOptions, scopeReady } = materialSelector
  const capabilityValidator: CapabilityValidatorBinding =
    capabilityValidation === undefined
      ? UNBOUND_CAPABILITY_VALIDATOR
      : capabilityValidation(warehouseId)
  const operation = capabilityOperationFor(documentType)
  const lines = useWatch({ control, name: namePrefix })
  const usedSerialsByLine = useMemo(() => {
    const serialsByLine = (lines ?? []).map((line) => serialsOfUnits(line.assetInputs ?? []))
    return serialsByLine.map((_serials, index) => serialsOfOtherLines(serialsByLine, index))
  }, [lines])
  const capabilityGate = useMemo(
    () => capabilityGateForLines(lines ?? [], operation, capabilityValidator.validates),
    [lines, operation, capabilityValidator.validates],
  )
  const linesErrorMessage = (
    formState.errors as Record<
      string,
      { root?: { message?: string }; message?: string } | undefined
    >
  )[namePrefix]
  const linesError = linesErrorMessage?.root?.message ?? linesErrorMessage?.message

  const loadAssetMaterials = useMemo<OptionLoader<Material>>(
    () => async (query) => {
      const options = await loadAllOptions(query)
      return options.filter(
        (option) => option.payload !== undefined && isAssetMaterial(option.payload),
      )
    },
    [loadAllOptions],
  )

  useEffect(() => {
    onCapabilityGateChange?.(capabilityGate)
  }, [capabilityGate, onCapabilityGateChange])

  return (
    <div data-slot="asset-line-editor" className="flex flex-col gap-3">
      {fields.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          لم تُضف بنود أصول بعد. اختر مادة من نوع أصل وسجّل وحدة لكل بند ليُتاح حفظ المسودة.
        </p>
      ) : (
        fields.map((field, index) => (
          <AssetLineRow
            key={field.id}
            allowAssetNumber={allowAssetNumber}
            index={index}
            disabled={disabled}
            loadMaterials={loadAssetMaterials}
            namePrefix={namePrefix}
            onRemove={() => remove(index)}
            operation={operation}
            otherUsedSerials={usedSerialsByLine[index] ?? []}
            scopeReady={scopeReady}
            validates={capabilityValidator.validates}
          />
        ))
      )}
      {linesError !== undefined ? (
        <p role="alert" className="text-sm text-destructive">
          {linesError}
        </p>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        disabled={disabled || !scopeReady}
        onClick={() => append(createEmptyAssetLine())}
      >
        <IconPlus aria-hidden data-icon="inline-start" />
        إضافة بند أصل
      </Button>
    </div>
  )
}
