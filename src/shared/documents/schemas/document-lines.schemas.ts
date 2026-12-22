import { z } from 'zod'

import { formatNumber } from '@/shared/utils/format'
import type {
  CompleteDraftLine,
  DocumentType,
  OpeningType,
} from '@/shared/documents/types/document-wire.types'
import type { Material } from '@/shared/types/catalog.wire-types'

/**
 * Document-line capture schemas and draft mappings for the shared document
 * engine. Two sibling editors own the `lines` FieldArray of a page-owned
 * React Hook Form, in separate containers:
 *
 * - Quantity lines (e12-t04): {@link quantityLineSchema} /
 *   {@link DocumentLinesContainer} / {@link toCompleteDraftLines}. Asset-kind
 *   materials are excluded and this mapper never carries an asset list.
 * - Asset lines (e12-t05): {@link assetLineSchema} /
 *   {@link AssetLinesContainer} / {@link toCompleteDraftAssetLines}.
 *
 * Both editors read the page's form context through their own `lines` name
 * prefix; pages compose the two containers side by side and flatten them
 * through the matching mapper into `buildCompleteDraftRequest`.
 */

export type QuantityLineFeatures = {
  batchNumber?: boolean
  expiryDate?: boolean
  openingType?: boolean
  unitPrice?: boolean
}

/** Per-document-type feature presets from the PRD line tables. */
export const QUANTITY_LINE_FEATURES_BY_TYPE: Readonly<
  Record<Exclude<DocumentType, 'Adjustment'>, QuantityLineFeatures>
> = {
  Receiving: { unitPrice: true, batchNumber: true, expiryDate: true },
  Issue: {},
  Transfer: {},
  Return: {},
  Opening: { openingType: true },
}

export const OPENING_TYPE_LABELS: Readonly<Record<OpeningType, string>> = {
  Initial: 'افتتاحية أولية',
  Correction: 'افتتاحية تصحيحية',
}

/**
 * Opening types a NEW line may choose. D-OPEN-02 supersedes Correction: the
 * domain rejects it at submit and post (`OpeningDocumentErrors.
 * CorrectionRequiresAdjustment`), so offering it only produces a draft that can
 * never leave Draft. Historical Correction lines still render their Arabic
 * label read-only through {@link OPENING_TYPE_LABELS}.
 */
export const NEW_OPENING_TYPES: readonly OpeningType[] = ['Initial']

const NON_NEGATIVE_PRICE = z.coerce
  .number('يجب إدخال سعر صحيح.')
  .min(0, 'يجب ألا يقل السعر عن صفر.')
  .transform((value) => (value === 0 ? undefined : value))

/**
 * One quantity line. `quantity` lives in the selected unit; the conversion
 * factor is never client-supplied (server-derived per D-UOM-01) — the client
 * keeps `conversionId` and a discardable `baseQuantity` draft preview only.
 */
export const quantityLineSchema = z.object({
  /** Server-side line identity, present when editing an existing draft. */
  lineId: z.uuid().optional(),
  materialId: z.uuid('يجب اختيار مادة صالحة.'),
  /**
   * Display snapshots captured at material selection (never sent).
   * `materialKind` drives the D-IAR-01 existing-asset selector on Issue
   * Asset-kind lines.
   */
  materialNameAr: z.string().trim().min(1, 'يجب اختيار مادة صالحة.'),
  materialDomainId: z.string().optional(),
  baseUnitId: z.string().optional(),
  baseUnitNameAr: z.string().optional(),
  /** 'Asset' when the selected material's kind is Asset (snapshot only). */
  materialKind: z.string().optional(),
  quantity: z.coerce.number('يجب إدخال كمية صحيحة.').gt(0, 'يجب أن تكون الكمية أكبر من صفر.'),
  /**
   * D-IAR-01: ids of the specific existing assets this Issue line moves.
   * Validated against quantity by the page-level gate; mapped to
   * `DocumentLineInput.assetIds` on submission for Asset-kind lines only.
   */
  assetIds: z.array(z.uuid()).optional(),
  /** Omitted or empty = the material base unit. */
  unitId: z.string().optional(),
  /** Selected alternative unit conversion; null/empty = the base unit. */
  conversionId: z.string().nullable().optional(),
  /** Draft preview of quantity × conversion factor; server derives the authoritative value. */
  baseQuantity: z.number().optional(),
  unitPrice: NON_NEGATIVE_PRICE.optional(),
  batchNumber: z.string().trim().max(50, 'يجب ألا يتجاوز رقم الدفعة 50 محرفاً.').optional(),
  expiryDate: z.string().date('تاريخ انتهاء غير صالح؛ استخدم صيغة YYYY-MM-DD.').optional(),
  openingType: z.enum(['Initial', 'Correction']).optional(),
})

export type QuantityLineValues = z.infer<typeof quantityLineSchema>

/**
 * Demand in the material's base unit for inventory checks. Alternative-unit
 * lines must use their derived preview; falling back to the entered quantity
 * would compare unlike units when the preview is not available.
 */
export function baseQuantityForBalance(
  line: Pick<Partial<QuantityLineValues>, 'quantity' | 'conversionId' | 'baseQuantity'>,
): number | undefined {
  if (line.conversionId !== undefined && line.conversionId !== null && line.conversionId !== '') {
    return typeof line.baseQuantity === 'number' &&
      Number.isFinite(line.baseQuantity) &&
      line.baseQuantity >= 0
      ? line.baseQuantity
      : undefined
  }

  return typeof line.quantity === 'number' && Number.isFinite(line.quantity)
    ? line.quantity
    : undefined
}

/** A valid entered alternative-unit quantity without a trustworthy base preview. */
export function needsBaseQuantityPreview(
  line: Pick<Partial<QuantityLineValues>, 'quantity' | 'conversionId' | 'baseQuantity'>,
): boolean {
  return (
    line.conversionId !== undefined &&
    line.conversionId !== null &&
    line.conversionId !== '' &&
    typeof line.quantity === 'number' &&
    Number.isFinite(line.quantity) &&
    line.quantity > 0 &&
    baseQuantityForBalance(line) === undefined
  )
}

/**
 * Blank row appended by the editor's "إضافة بند" button. `materialId` is an
 * empty string (mapped to a uuid error by the schema) so an untouched row is
 * visibly incomplete, and `quantity` starts at 0 so the input renders the
 * placeholder instead of `NaN`.
 */
export function createEmptyQuantityLine(): QuantityLineValues {
  return {
    materialId: '',
    materialNameAr: '',
    materialDomainId: '',
    quantity: 0,
  }
}

/** The `lines` field-group every document page form carries. */
export interface DocumentLinesContainer {
  lines: QuantityLineValues[]
}

/** Empty rows carry no material yet; active rows never repeat one material id. */
export function linesHaveUniqueMaterials(lines: readonly { materialId: string }[]): boolean {
  const seen = new Set<string>()
  for (const line of lines) {
    if (line.materialId === '') {
      continue
    }
    if (seen.has(line.materialId)) {
      return false
    }
    seen.add(line.materialId)
  }
  return true
}

export const documentLinesSchema = z
  .array(quantityLineSchema)
  .min(1, 'أضف بنداً واحداً على الأقل.')
  .refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  })

export type DocumentLinesValues = z.infer<typeof documentLinesSchema>

/**
 * A decimal read EXACTLY from a JS number's shortest round-trip string:
 * `value = coefficient × 10^-scale`. JS numbers are binary, so `3 × 0.1` is
 * `0.30000000000000004`; keeping the printed decimal instead of the binary
 * approximation is what lets the client compare at the server's scale.
 */
interface DecimalValue {
  readonly coefficient: bigint
  readonly scale: number
}

/** Reads `value` as the decimal it prints as, or null when not finite. */
function decimalFromNumber(value: number): DecimalValue | null {
  if (!Number.isFinite(value)) return null
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))
  if (match === null) return null
  const [, sign = '', integerPart = '0', fractionPart = '', exponentPart = '0'] = match
  const digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '')
  const coefficient = BigInt(digits) * (sign === '-' ? -1n : 1n)
  const scale = fractionPart.length - Number(exponentPart)
  if (scale >= 0) return { coefficient, scale }
  return { coefficient: coefficient * 10n ** BigInt(-scale), scale: 0 }
}

/**
 * Rounds a decimal to integer thousandths (the server's decimal(18,3) scale),
 * midpoint away from zero like `BaseQuantityCalculator`'s `decimal.Round(...,
 * 3, MidpointRounding.AwayFromZero)`. Exact integer arithmetic: no epsilon.
 */
function toThousandths(decimal: DecimalValue): bigint {
  if (decimal.scale <= 3) {
    return decimal.coefficient * 10n ** BigInt(3 - decimal.scale)
  }
  const divisor = 10n ** BigInt(decimal.scale - 3)
  const magnitude = decimal.coefficient < 0n ? -decimal.coefficient : decimal.coefficient
  const quotient = magnitude / divisor
  const remainder = magnitude % divisor
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient
  return decimal.coefficient < 0n ? -rounded : rounded
}

/**
 * Compares two quantities at the server's 3-decimal scale. Tolerance-free
 * decimal arithmetic, so the binary boundary `3 × 0.1` (0.30000000000000004)
 * compares EQUAL to 0.3 instead of falsely exceeding it; the hint and the form
 * gate both go through this one rule.
 */
export function compareQuantities(left: number, right: number): number {
  const leftDecimal = decimalFromNumber(left)
  const rightDecimal = decimalFromNumber(right)
  if (leftDecimal === null || rightDecimal === null) {
    return left === right ? 0 : left < right ? -1 : 1
  }
  const leftThousandths = toThousandths(leftDecimal)
  const rightThousandths = toThousandths(rightDecimal)
  return leftThousandths === rightThousandths ? 0 : leftThousandths < rightThousandths ? -1 : 1
}

/** True when a known balance cannot cover the requested line quantity (e16-t04). */
export function overBalance(
  balance: number | null | undefined,
  quantity: number | undefined,
): boolean {
  // undefined = lookup loading/unknown → never blocks; a null balance row
  // means the warehouse holds nothing, which DOES block any positive request.
  if (balance === undefined) return false
  if (typeof quantity !== 'number' || Number.isNaN(quantity)) return false
  const available = balance === null ? 0 : balance
  if (!Number.isFinite(quantity)) return quantity > available
  return compareQuantities(quantity, available) > 0
}

/**
 * Arabic per-line balance hint (e16-t04). `undefined` (lookup loading or no
 * material yet) renders nothing; a known balance states the available stock;
 * an over-balance request is phrased as the blocking problem it will become.
 */
export function balanceHintAr(
  balance: number | null | undefined,
  quantity: number | undefined,
): string | null {
  if (balance === undefined) return null
  const available = balance === null ? 0 : balance
  if (!overBalance(balance, quantity)) {
    return `الرصيد المتاح في المستودع: ${formatNumber(available)}`
  }
  return `الكمية المطلوبة تتجاوز الرصيد المتاح (${formatNumber(available)}).`
}

/**
 * quantity × factor rounded to the server's decimal(18,3) scale, the D-UOM-01
 * draft preview shown to the keeper. The multiplication is done in exact
 * decimal arithmetic (see {@link DecimalValue}), so `3 × 0.1` is 0.3 and a
 * midpoint such as `1.2345` rounds away from zero exactly like
 * `BaseQuantityCalculator`.
 */
export function deriveBaseQuantity(quantity: number, factor: number): number {
  const quantityDecimal = decimalFromNumber(quantity)
  const factorDecimal = decimalFromNumber(factor)
  if (quantityDecimal === null || factorDecimal === null) return quantity * factor
  const product: DecimalValue = {
    coefficient: quantityDecimal.coefficient * factorDecimal.coefficient,
    scale: quantityDecimal.scale + factorDecimal.scale,
  }
  return Number(toThousandths(product)) / 1000
}

/**
 * The base-quantity preview for an entered quantity and conversion factor,
 * or undefined when either side cannot produce a trustworthy preview. One rule
 * for the input handler, the conversion-selection handler and the effect that
 * recomputes after a material change.
 */
export function baseQuantityPreview(
  quantity: number | undefined,
  factor: number | undefined,
): number | undefined {
  return typeof quantity === 'number' &&
    Number.isFinite(quantity) &&
    quantity > 0 &&
    typeof factor === 'number' &&
    Number.isFinite(factor) &&
    factor > 0
    ? deriveBaseQuantity(quantity, factor)
    : undefined
}

/**
 * Maps form lines to the `complete-draft` line contract. Snapshot fields and
 * empty optionals are dropped; the unit is emitted only when one is actually
 * selected.
 *
 * Two draft-preview fields the form still captures have no slot in
 * `CompleteWarehouseDocumentDraftLine`: the selected conversion (`conversionId`)
 * and its derived `baseQuantity` preview. The server derives both from the
 * material and the chosen unit and never trusts a client override, so they are
 * display-only and are not sent.
 */
export function toCompleteDraftLines(lines: readonly QuantityLineValues[]): CompleteDraftLine[] {
  return lines.map((line) => ({
    materialId: line.materialId,
    quantity: line.quantity,
    // D-IAR-01: existing-asset references travel only on Asset-kind lines.
    ...(line.materialKind === 'Asset' && line.assetIds !== undefined && line.assetIds.length > 0
      ? { assetIds: line.assetIds }
      : {}),
    ...(line.unitId !== undefined && line.unitId !== '' ? { unitId: line.unitId } : {}),
    ...(line.unitPrice !== undefined ? { unitPrice: line.unitPrice } : {}),
    ...(line.batchNumber !== undefined && line.batchNumber.trim() !== ''
      ? { batchNumber: line.batchNumber.trim() }
      : {}),
    ...(line.expiryDate !== undefined && line.expiryDate.trim() !== ''
      ? { expiryDate: line.expiryDate.trim() }
      : {}),
    ...(line.openingType !== undefined ? { openingType: line.openingType } : {}),
  }))
}

// --- Asset line capture (e12-t05) -------------------------------------------

/**
 * Document types that may carry Asset-kind lines (D-MAT-01, PRD §6.1 and
 * §6.4). Receiving and Opening hoists register new assets — one Asset record
 * per unit — while Issue/Transfer/Return move existing Asset records and
 * must never create capture rows.
 */
export const ASSET_LINE_DOCUMENT_TYPES = ['Receiving', 'Opening'] as const

export type AssetLineDocumentType = (typeof ASSET_LINE_DOCUMENT_TYPES)[number]

/** Narrowed Material union member (materialKind 'Asset', requiresAssetNumber true, trackingType 'Serial'). */
export type AssetKindMaterial = Extract<Material, { materialKind: 'Asset' }>

/** Type guard pages use to partition candidate materials/draft rows between the capture editors. */
export function isAssetMaterial(material: Material): material is AssetKindMaterial {
  return material.materialKind === 'Asset'
}

/** Calendar-valid YYYY-MM-DD check — same format constraint as z.string().date(). */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/**
 * Optional contract date field (`YYYY-MM-DD`). A cleared date input is
 * accepted as empty (the draft mapper drops it) while non-calendar values
 * fail with an Arabic message.
 */
function optionalDateField(messageAr: string) {
  return z
    .string()
    .refine((value) => value === '' || isCalendarDate(value), { message: messageAr })
    .transform((value) => (value === '' ? undefined : value))
    .optional()
}

/**
 * One captured asset unit. The live `AssetInput` request contract carries only
 * `assetNumber` and `serialNumber`; the draft may hold empty rows because the
 * server allocates a missing institutional asset number at posting
 * ("assetNumber may be supplied by an authorized user or allocated by the
 * server during posting; every resulting Asset has a non-null institutional
 * asset number"). `serialNumber` stays an optional manufacturer identifier.
 */
export const assetInputSchema = z.object({
  /** Optional in draft (VARCHAR(100) per ERD); server-allocated on posting. */
  assetNumber: z.string().trim().max(100, 'يجب ألا يتجاوز رقم الأصل 100 محرفاً.').optional(),
  /** Optional manufacturer identifier; never a substitute for the asset number. */
  serialNumber: z.string().trim().max(200, 'يجب ألا يتجاوز الرقم التسلسلي 200 محرفاً.').optional(),
  /**
   * CONTRACT GAP — NOT PERSISTED. `AssetInput` has no slot for these dates, so
   * the editor hides their inputs and the mapper never sends them; the server
   * derives them when it creates the Asset. Kept in the draft schema only so
   * removing them does not ripple the focused validation tests.
   * حقلان غير محفوظين: عقد AssetInput لا يحملهما، لذا تُخفى حقولهما ولا يُرسلان.
   */
  acquisitionDate: optionalDateField('تاريخ حصول غير صالح؛ استخدم صيغة YYYY-MM-DD.'),
  warrantyExpiry: optionalDateField('تاريخ انتهاء ضمان غير صالح؛ استخدم صيغة YYYY-MM-DD.'),
})

export type AssetInputValues = z.infer<typeof assetInputSchema>

/**
 * One asset line. Asset units are base-unit counted — `unitId`/`conversionId`
 * never appear (no unit conversion for D-MAT-01 fixed assets), `quantity`
 * derives from the unit count, and every field is one per-unit `AssetInput`.
 */
export const assetLineSchema = z
  .object({
    /** Server-side line identity, present when editing an existing draft. */
    lineId: z.uuid().optional(),
    materialId: z.uuid('يجب اختيار مادة صالحة.'),
    /** Display snapshots captured at material selection (never sent). */
    materialNameAr: z.string().trim().min(1, 'يجب اختيار مادة صالحة.'),
    materialDomainId: z.string().optional(),
    baseUnitId: z.string().optional(),
    baseUnitNameAr: z.string().optional(),
    /** Derived unit count, never client-edited; must equal `assetInputs.length`. */
    quantity: z
      .number()
      .int('يجب أن تكون الكمية رقماً صحيحاً.')
      .min(0, 'يجب ألا تكون الكمية سالبة.'),
    /** One asset input per unit (D-MAT-01: one Asset record per unit on post). */
    assetInputs: z.array(assetInputSchema).min(1, 'أضف وحدة/أصلاً واحداً على الأقل.'),
  })
  .refine((line) => line.quantity === 0 || line.quantity === line.assetInputs.length, {
    message: 'يجب أن تساوي الكمية عدد وحدات الأصل المسجلة (وحدة لكل أصل).',
  })

export type AssetLineValues = z.infer<typeof assetLineSchema>

/** Blank unit row appended by the editor's "إضافة وحدة/أصل" button. */
export function createEmptyAssetInput(): AssetInputValues {
  return {}
}

/**
 * Blank asset line appended by the editor's "إضافة بند أصل" button.
 * `materialId` is an empty string (mapped to a uuid error by the schema) and
 * the line starts with one empty unit so the unit card renders immediately.
 */
export function createEmptyAssetLine(): AssetLineValues {
  return {
    materialId: '',
    materialNameAr: '',
    materialDomainId: '',
    quantity: 0,
    assetInputs: [createEmptyAssetInput()],
  }
}

/** The `lines` field-group an asset-capture page form carries. */
export interface AssetLinesContainer {
  lines: AssetLineValues[]
}

export const assetLinesSchema = z
  .array(assetLineSchema)
  .min(1, 'أضف بنداً واحداً على الأقل.')
  .refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  })

export type AssetLinesValues = z.infer<typeof assetLinesSchema>

/**
 * Maps asset-capture form lines to the `complete-draft` line contract.
 *
 * `CompleteWarehouseDocumentDraftLine.assetInputs` is the collection the live
 * route reads to register one Asset per unit at post (D-MAT-01): a blank
 * `assetNumber` is a recorded decision meaning "allocate one at post", while a
 * supplied one is an institutional number the server must find unique.
 *
 * `acquisitionDate` and `warrantyExpiry` have no slot on the wire `AssetInput`:
 * their inputs are hidden in the editor and never sent here. The server derives
 * them when it creates the Asset (sending them would be a 400 rather than a
 * saved field). The draft schema keeps them only so removal does not ripple the
 * focused validation tests; see the CONTRACT GAP note on `assetInputSchema`.
 */
export function toCompleteDraftAssetLines(
  lines: readonly AssetLineValues[],
  openingType?: OpeningType,
): CompleteDraftLine[] {
  return lines.map((line) => ({
    materialId: line.materialId,
    quantity: line.quantity,
    ...(openingType === undefined ? {} : { openingType }),
    ...(line.assetInputs.length === 0
      ? {}
      : {
          assetInputs: line.assetInputs.map((assetInput) => ({
            ...(assetInput.assetNumber === undefined || assetInput.assetNumber === ''
              ? {}
              : { assetNumber: assetInput.assetNumber }),
            ...(assetInput.serialNumber === undefined || assetInput.serialNumber === ''
              ? {}
              : { serialNumber: assetInput.serialNumber }),
          })),
        }),
  }))
}
