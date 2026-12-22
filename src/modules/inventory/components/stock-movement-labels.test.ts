import { describe, expect, it } from 'vitest'

import {
  STOCK_MOVEMENT_TYPE_LABELS_AR,
  stockMovementDisplayLabelAr,
  stockMovementTypeLabelAr,
} from './stock-movement-labels'

describe('stock movement labels', () => {
  it('covers every generated canonical stock-movement type in Arabic', () => {
    expect(STOCK_MOVEMENT_TYPE_LABELS_AR).toEqual({
      AdjustmentIn: 'تسوية بالزيادة',
      AdjustmentOut: 'تسوية بالنقص',
      Issue: 'صرف',
      Opening: 'رصيد افتتاحي',
      Receipt: 'استلام',
      TransferIn: 'تحويل وارد',
      TransferOut: 'تحويل صادر',
    })
  })

  it('qualifies only adjustments whose delta runs opposite to their type label', () => {
    // Real compensating count adjustment: an `AdjustmentIn` that decreased
    // the balance by 2 must not read as a plain increase.
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentIn', quantityDelta: -2 })).toBe(
      'تسوية بالزيادة (أثرها نقص في الرصيد)',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentOut', quantityDelta: 2 })).toBe(
      'تسوية بالنقص (أثرها زيادة في الرصيد)',
    )
    // The qualifier describes the balance effect only; it never claims the
    // movement reverses another movement.
    expect(
      stockMovementDisplayLabelAr({ movementType: 'AdjustmentIn', quantityDelta: -2 }),
    ).not.toMatch(/عكس|إلغاء|استرداد|مرتبط/)
  })

  it('keeps the literal label for normal, zero-delta, and other-type movements', () => {
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentIn', quantityDelta: 2 })).toBe(
      'تسوية بالزيادة',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentIn', quantityDelta: 0 })).toBe(
      'تسوية بالزيادة',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentOut', quantityDelta: -2 })).toBe(
      'تسوية بالنقص',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'AdjustmentOut', quantityDelta: 0 })).toBe(
      'تسوية بالنقص',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'Receipt', quantityDelta: -2 })).toBe(
      'استلام',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'Issue', quantityDelta: 2 })).toBe('صرف')
    expect(stockMovementDisplayLabelAr({ movementType: 'TransferIn', quantityDelta: -1 })).toBe(
      'تحويل وارد',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'TransferOut', quantityDelta: 1 })).toBe(
      'تحويل صادر',
    )
    expect(stockMovementDisplayLabelAr({ movementType: 'Opening', quantityDelta: -1 })).toBe(
      'رصيد افتتاحي',
    )
    // The literal type label (used by filters) is untouched by the qualifier.
    expect(stockMovementTypeLabelAr('AdjustmentIn')).toBe('تسوية بالزيادة')
    expect(stockMovementTypeLabelAr('AdjustmentOut')).toBe('تسوية بالنقص')
  })

  it('does not introduce a legacy Return movement type', () => {
    expect(stockMovementTypeLabelAr('Receipt')).toBe('استلام')
    expect('Return' in STOCK_MOVEMENT_TYPE_LABELS_AR).toBe(false)
  })
})
