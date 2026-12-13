import { describe, expect, it } from 'vitest'

import type { SessionUser } from '@/shared/auth/session.types'
import { toSessionUserInitials } from './session-display'

function sessionUser(overrides: Partial<SessionUser> = {}): SessionUser {
  return {
    id: 'user-1',
    email: 'ahmad@example.test',
    firstName: '',
    lastName: '',
    employeeId: null,
    employeeName: null,
    ...overrides,
  }
}

describe('toSessionUserInitials', () => {
  it('takes the first letter of each of the first two name parts', () => {
    expect(toSessionUserInitials(sessionUser({ firstName: 'Ahmed', lastName: 'Alhariri' }))).toBe(
      'AA',
    )
  })

  it('skips the Arabic definite article in a family name', () => {
    // "الحريري" contributes ح, not the article's ا — "أح", not "أا".
    expect(toSessionUserInitials(sessionUser({ firstName: 'أحمد', lastName: 'الحريري' }))).toBe(
      'أح',
    )
  })

  it('takes only two parts, and never strips the article from the first part', () => {
    expect(toSessionUserInitials(sessionUser({ firstName: 'محمد', lastName: 'بن سالم' }))).toBe(
      'مب',
    )
    // First part keeps its leading ا; only the second part is article-aware.
    expect(toSessionUserInitials(sessionUser({ firstName: 'الحارثي', lastName: 'محمد' }))).toBe(
      'ام',
    )
  })

  it('leaves a degenerate article-only second part untouched', () => {
    // Stripping `ال` from "ال" would leave nothing, so its first letter stands.
    expect(toSessionUserInitials(sessionUser({ firstName: 'علي', lastName: 'ال' }))).toBe('عا')
  })

  it('leaves Latin names unchanged', () => {
    expect(toSessionUserInitials(sessionUser({ firstName: 'Ahmed', lastName: 'Al-Hariri' }))).toBe(
      'AA',
    )
    expect(toSessionUserInitials(sessionUser({ firstName: 'Ahmed', lastName: '' }))).toBe('A')
  })

  it('returns a single initial for a one-word name', () => {
    expect(toSessionUserInitials(sessionUser({ firstName: 'أحمد', lastName: '' }))).toBe('أ')
  })

  it('leaves parts at or below the length guard untouched', () => {
    // A 3-character part beginning with `ال` keeps its first character: the
    // article is skipped only when the part is longer than 3 characters.
    expect(toSessionUserInitials(sessionUser({ firstName: 'أحمد', lastName: 'الا' }))).toBe('أا')
    // A single-letter part is likewise untouched.
    expect(toSessionUserInitials(sessionUser({ firstName: 'أحمد', lastName: 'ب' }))).toBe('أب')
  })

  it('falls back through the display-name chain instead of returning empty', () => {
    // No name parts and no email: `toSessionUserDisplayName` supplies '—',
    // so the bubble still gets a character (the '؟' guard covers a truly
    // empty display string).
    expect(toSessionUserInitials(sessionUser({ email: '' }))).toBe('—')
    expect(toSessionUserInitials(sessionUser({ employeeName: 'ليلى حسن' }))).toBe('لح')
  })
})
