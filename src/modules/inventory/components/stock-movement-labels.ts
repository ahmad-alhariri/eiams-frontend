import type { MovementType } from '@/modules/inventory/types/inventory.api-types'

/**
 * Canonical Arabic presentation labels for the `MovementType` union declared
 * in the module's handwritten wire contract. Keeping this registry in the
 * Inventory module gives the ledger and its later provenance page one typed
 * source, without introducing legacy event names or deriving a movement from
 * its quantity.
 */
export const STOCK_MOVEMENT_TYPE_LABELS_AR = {
  Receipt: 'استلام',
  Issue: 'صرف',
  TransferIn: 'تحويل وارد',
  TransferOut: 'تحويل صادر',
  AdjustmentIn: 'تسوية بالزيادة',
  AdjustmentOut: 'تسوية بالنقص',
  Opening: 'رصيد افتتاحي',
} as const satisfies Record<MovementType, string>

export function stockMovementTypeLabelAr(type: MovementType): string {
  return STOCK_MOVEMENT_TYPE_LABELS_AR[type]
}

/**
 * Display label for one movement row/detail. The literal type label above
 * stays the filter/report vocabulary and never changes, but an adjustment
 * whose signed delta runs opposite to its type's implied direction — a real
 * compensating count adjustment can arrive as an `AdjustmentIn` with a
 * negative delta — is qualified with its actual balance effect so the row
 * does not read as the opposite change. The qualifier states only that
 * effect; without provenance fields on the movement it never claims the
 * movement reverses another movement. Zero deltas, normal-sign adjustments,
 * and every other movement type keep the literal label.
 */
export function stockMovementDisplayLabelAr(movement: {
  movementType: MovementType
  quantityDelta: number
}): string {
  const label = stockMovementTypeLabelAr(movement.movementType)
  if (movement.movementType === 'AdjustmentIn' && movement.quantityDelta < 0) {
    return `${label} (أثرها نقص في الرصيد)`
  }
  if (movement.movementType === 'AdjustmentOut' && movement.quantityDelta > 0) {
    return `${label} (أثرها زيادة في الرصيد)`
  }
  return label
}
