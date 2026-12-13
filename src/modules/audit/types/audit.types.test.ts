import { describe, expect, it } from 'vitest'

import { AUDIT_MAX_RANGE_DAYS, auditRangeError } from './audit.types'

/**
 * The rule mirrors the server's `DateRangeLimits.IsValid`, evaluated on the
 * EFFECTIVE bounds the page sends: both bounds present, the effective lower
 * bound strictly before the effective upper one, and a span of at most
 * 366 days. The live 400 for a broken range reads
 * «FromUtc and ToUtc must form a half-open range no longer than 366 days.»
 * Picking the same calendar day twice is therefore valid — its effective
 * bounds are local midnight → local end-of-day.
 */
describe('auditRangeError', () => {
  const from = new Date(2026, 0, 1)
  const to = new Date(2026, 0, 2)

  it('accepts an absent range', () => {
    expect(auditRangeError({ from: undefined, to: undefined })).toBeNull()
  })

  it('accepts a bounded range inside the maximum span', () => {
    expect(auditRangeError({ from, to })).toBeNull()
  })

  it('accepts the same calendar day for both bounds', () => {
    expect(auditRangeError({ from, to: from })).toBeNull()
  })

  it('rejects a half-filled range on the missing bound', () => {
    expect(auditRangeError({ from, to: undefined })).toEqual({
      field: 'to',
      messageAr: 'حدّد «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» معًا.',
    })
    expect(auditRangeError({ from: undefined, to })).toEqual({
      field: 'from',
      messageAr: 'حدّد «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» معًا.',
    })
  })

  it('rejects an inverted range on the upper bound', () => {
    expect(auditRangeError({ from: to, to: from })).toEqual({
      field: 'to',
      messageAr: 'يجب أن يكون «إلى تاريخ الإنشاء» بعد «من تاريخ الإنشاء».',
    })
  })

  it('accepts a span whose effective bounds fit the maximum and rejects one day more', () => {
    // 2026 is not a leap year: Jan 1 → next Jan 1 is a 365-day span, so its
    // effective end-of-day bound still fits inside 366 days; Jan 2 does not.
    expect(auditRangeError({ from, to: new Date(2027, 0, 1) })).toBeNull()
    expect(auditRangeError({ from, to: new Date(2027, 0, 2) })).toEqual({
      field: 'to',
      messageAr: `نطاق «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» لا يتجاوز ${AUDIT_MAX_RANGE_DAYS} يومًا.`,
    })
  })
})
