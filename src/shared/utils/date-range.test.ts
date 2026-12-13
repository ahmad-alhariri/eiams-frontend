import { describe, expect, it } from 'vitest'

import {
  endOfLocalDayIso,
  localDateRangeError,
  MAX_DATE_RANGE_DAYS,
  startOfLocalDayIso,
} from './date-range'

const LABELS = { fromLabelAr: 'من تاريخ الإنشاء', toLabelAr: 'إلى تاريخ الإنشاء' }

describe('local day boundaries', () => {
  it('converts the lower bound to local midnight and the upper bound to local end-of-day', () => {
    const picked = new Date(2026, 7, 20, 15, 30, 45, 123)

    expect(startOfLocalDayIso(picked)).toBe(new Date(2026, 7, 20).toISOString())
    expect(endOfLocalDayIso(picked)).toBe(new Date(2026, 7, 20, 23, 59, 59, 999).toISOString())
    // A record at 10:00 on the picked day falls inside [start, end).
    const atTen = new Date(2026, 7, 20, 10).toISOString()
    expect(atTen >= (startOfLocalDayIso(picked) ?? '')).toBe(true)
    expect(atTen < (endOfLocalDayIso(picked) ?? '')).toBe(true)
  })

  it('passes an absent bound through as undefined', () => {
    expect(startOfLocalDayIso(undefined)).toBeUndefined()
    expect(endOfLocalDayIso(undefined)).toBeUndefined()
  })
})

describe('localDateRangeError', () => {
  const from = new Date(2026, 0, 1)
  const to = new Date(2026, 0, 2)

  it('accepts an absent range', () => {
    expect(localDateRangeError({ from: undefined, to: undefined }, LABELS)).toBeNull()
  })

  it('accepts the same calendar day for both bounds (effective midnight → end-of-day)', () => {
    expect(localDateRangeError({ from, to: from }, LABELS)).toBeNull()
  })

  it('rejects a half-filled range on the missing bound', () => {
    expect(localDateRangeError({ from, to: undefined }, LABELS)).toEqual({
      field: 'to',
      messageAr: 'حدّد «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» معًا.',
    })
    expect(localDateRangeError({ from: undefined, to }, LABELS)).toEqual({
      field: 'from',
      messageAr: 'حدّد «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» معًا.',
    })
  })

  it('rejects an inverted range on the upper bound', () => {
    expect(localDateRangeError({ from: to, to: from }, LABELS)).toEqual({
      field: 'to',
      messageAr: 'يجب أن يكون «إلى تاريخ الإنشاء» بعد «من تاريخ الإنشاء».',
    })
  })

  it('accepts a span whose effective bounds fit the maximum and rejects one day more', () => {
    // 2026 is not a leap year: Jan 1 → next Jan 1 spans 365 days, so the
    // effective end-of-day bound still fits inside 366 days; Jan 2 does not.
    expect(
      localDateRangeError({ from, to: new Date(2027, 0, 1) }, LABELS),
    ).toBeNull()
    expect(localDateRangeError({ from, to: new Date(2027, 0, 2) }, LABELS)).toEqual({
      field: 'to',
      messageAr: `نطاق «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» لا يتجاوز ${MAX_DATE_RANGE_DAYS} يومًا.`,
    })
  })
})
