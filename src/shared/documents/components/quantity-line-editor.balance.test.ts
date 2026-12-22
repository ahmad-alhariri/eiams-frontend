import { describe, expect, it } from 'vitest'

import {
  balanceHintAr,
  baseQuantityForBalance,
  compareQuantities,
  deriveBaseQuantity,
  needsBaseQuantityPreview,
  overBalance,
} from '@/shared/documents/schemas/document-lines.schemas'

describe('overBalance', () => {
  it('blocks when the requested quantity exceeds a known balance', () => {
    expect(overBalance(5, 6)).toBe(true)
    expect(overBalance(5, 5)).toBe(false)
    expect(overBalance(5, 0)).toBe(false)
  })

  it('treats a missing balance row (null) as zero available', () => {
    expect(overBalance(null, 1)).toBe(true)
    expect(overBalance(null, 0)).toBe(false)
  })

  it('never blocks while the balance is unknown', () => {
    expect(overBalance(undefined, 999)).toBe(false)
  })

  it('treats an untouched quantity as zero', () => {
    expect(overBalance(0, undefined)).toBe(false)
    expect(overBalance(null, undefined)).toBe(false)
  })

  it('compares at the server 3-decimal scale instead of binary floating point', () => {
    // 3 × 0.1 is 0.30000000000000004 in JS; the server sees 0.300.
    expect(3 * 0.1).not.toBe(0.3)
    expect(compareQuantities(3 * 0.1, 0.3)).toBe(0)
    expect(overBalance(0.3, 3 * 0.1)).toBe(false)
    expect(overBalance(0.3, deriveBaseQuantity(3, 0.1))).toBe(false)
    expect(overBalance(0.3, 0.1 + 0.2)).toBe(false)
    expect(overBalance(0.2, 0.1 + 0.2)).toBe(true)
    // Values beyond the server scale round like BaseQuantityCalculator:
    // 0.3004 is stored as 0.300, 0.301 exceeds the balance.
    expect(overBalance(0.3, 0.3004)).toBe(false)
    expect(overBalance(0.3, 0.301)).toBe(true)
  })
})

describe('balanceHintAr', () => {
  it('renders nothing while the balance is unknown or loading', () => {
    expect(balanceHintAr(undefined, 3)).toBeNull()
  })

  it('states the available stock when the request fits', () => {
    expect(balanceHintAr(12, 3)).toBe('الرصيد المتاح في المستودع: ١٢')
    expect(balanceHintAr(null, 0)).toBe('الرصيد المتاح في المستودع: ٠')
  })

  it('phrases an over-balance request as the blocking problem', () => {
    const hint = balanceHintAr(2, 5)
    expect(hint).toContain('تتجاوز الرصيد المتاح')
    expect(hint).toContain('٢')
  })

  it('does not report an over-balance at a binary floating-point boundary', () => {
    expect(balanceHintAr(0.3, 3 * 0.1)).toBe('الرصيد المتاح في المستودع: ٠٫٣')
  })
})

describe('base-unit balance demand', () => {
  it('rounds previews to three decimal places using midpoint-away-from-zero semantics', () => {
    expect(deriveBaseQuantity(3, 0.1)).toBe(0.3)
    expect(deriveBaseQuantity(1.2345, 1)).toBe(1.235)
    expect(deriveBaseQuantity(-1.2345, 1)).toBe(-1.235)
  })

  it('uses the derived base quantity for converted lines, including fractional factors', () => {
    const line = { quantity: 4, conversionId: 'conversion', baseQuantity: 2 }
    expect(baseQuantityForBalance(line)).toBe(2)
    expect(overBalance(2.5, baseQuantityForBalance(line))).toBe(false)
    expect(overBalance(1.5, baseQuantityForBalance(line))).toBe(true)
  })

  it('never falls back to the entered unit quantity when a conversion preview is missing', () => {
    const line = { quantity: 4, conversionId: 'conversion' }
    expect(baseQuantityForBalance(line)).toBeUndefined()
    expect(needsBaseQuantityPreview(line)).toBe(true)
  })

  it('uses the entered quantity when the line is in its base unit and clears stale conversions', () => {
    expect(baseQuantityForBalance({ quantity: 4 })).toBe(4)
    expect(baseQuantityForBalance({ quantity: 4, conversionId: null, baseQuantity: 40 })).toBe(4)
    expect(needsBaseQuantityPreview({ quantity: 4, conversionId: null })).toBe(false)
  })
})
