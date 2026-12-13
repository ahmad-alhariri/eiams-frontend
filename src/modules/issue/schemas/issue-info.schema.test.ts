import { describe, expect, it } from 'vitest'
import {
  issueInfoSchema,
  ISSUE_REASON_MAX_LENGTH,
  ISSUE_RECIPIENT_TYPES,
  recipientTypeLabelAr,
} from './issue-info.schema'

const VALID_RECIPIENT_ID = '550e8400-e29b-41d4-a716-446655440000'

describe('issue-info schema parity', () => {
  it('matches backend 200-char cap exactly', () => {
    expect(ISSUE_REASON_MAX_LENGTH).toBe(200)
  })

  it('exposes only the three writable recipient types (no External)', () => {
    expect(ISSUE_RECIPIENT_TYPES).toEqual(['Employee', 'OrganizationalUnit', 'Site'])
    expect(ISSUE_RECIPIENT_TYPES).not.toContain('External')
  })

  it('rejects External as a recipientType write value', () => {
    expect(() =>
      issueInfoSchema.parse({
        recipientType: 'External',
        recipientId: VALID_RECIPIENT_ID,
        issueReason: 'صرف لجهة خارجية',
      }),
    ).toThrow()
  })

  it('still labels External for read-side resilience', () => {
    expect(recipientTypeLabelAr('External')).toBe('جهة خارجية')
    expect(recipientTypeLabelAr('Employee')).toBe('موظف')
    // Unknown foreign values render as-is.
    expect(recipientTypeLabelAr('LegacyType')).toBe('LegacyType')
  })

  it('passes at 200 chars', () => {
    const result = issueInfoSchema.parse({
      recipientType: 'Employee',
      recipientId: '550e8400-e29b-41d4-a716-446655440000',
      issueReason: 'a'.repeat(200),
    })
    expect(result.issueReason.length).toBe(200)
  })

  it('fails at 201 chars', () => {
    expect(() =>
      issueInfoSchema.parse({
        recipientType: 'Employee',
        recipientId: '550e8400-e29b-41d4-a716-446655440000',
        issueReason: 'a'.repeat(201),
      }),
    ).toThrow()
  })
})
