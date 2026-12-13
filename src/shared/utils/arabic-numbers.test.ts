import { describe, expect, it } from 'vitest'

import { toArabicDigits, toLatinDigits } from '@/shared/utils/arabic-numbers'

describe('toLatinDigits', () => {
  it('maps Arabic-Indic digits (٠-٩) to Latin digits', () => {
    expect(toLatinDigits('٢٠٢٤')).toBe('2024')
    expect(toLatinDigits('٠٩')).toBe('09')
  })

  it('maps Extended Arabic-Indic / Persian digits (۰-۹) to Latin digits', () => {
    expect(toLatinDigits('۲۰۲۴')).toBe('2024')
    expect(toLatinDigits('۰۰۱')).toBe('001')
  })

  it('leaves every non-digit character unchanged', () => {
    expect(toLatinDigits('2024/000123')).toBe('2024/000123')
    expect(toLatinDigits('رقم/٢٠٢٤ - twelve')).toBe('رقم/2024 - twelve')
  })

  it('normalizes mixed Latin and Arabic digits', () => {
    expect(toLatinDigits('2٠24/١٢3')).toBe('2024/123')
  })

  it('is the inverse of toArabicDigits for a digit-bearing string', () => {
    expect(toLatinDigits(toArabicDigits('2024/000123'))).toBe('2024/000123')
  })

  it('returns an empty string unchanged', () => {
    expect(toLatinDigits('')).toBe('')
  })
})
