import { describe, expect, it } from 'vitest'

import { userFormSchema } from './user.schemas'

/**
 * The four seeded role ids the backend serves for the well-known roles. They are
 * .NET `Guid` values whose RFC-9562 version and variant bits are zero, so they FAIL
 * `z.uuid()` in Zod 4. Validating them with `z.uuid()` made a correctly selected role
 * read as invalid while the control displayed its Arabic name, and the create-user
 * form could not be submitted. Fixtures that generate version-4 UUIDs never exposed
 * this, which is why these ids are pinned here explicitly.
 */
const SEEDED_ROLE_IDS = [
  '00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000002',
  '00000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000004',
]

const base = {
  email: 'keeper@eiams.local',
  username: 'keeper',
  firstName: 'خوري',
  lastName: 'وائل',
  password: 'Password123!',
  scopeType: 'Enterprise' as const,
  scopeId: '',
}

describe('userFormSchema create mode', () => {
  it.each(SEEDED_ROLE_IDS)('accepts the seeded role id %s', (roleId) => {
    const result = userFormSchema(true).safeParse({ ...base, roleId })
    expect(result.success).toBe(true)
  })

  it('accepts no status field at all, because no write body binds one', () => {
    // `CreateUserController-RequestBody` and `UpdateUserController-RequestBody`
    // both omit status. The schema must not invent it, and a payload carrying it
    // must not be rejected either — an absent field is simply not parsed.
    const result = userFormSchema(true).safeParse({
      ...base,
      roleId: SEEDED_ROLE_IDS[0],
      status: 'Suspended',
    })
    expect(result.success).toBe(true)
    expect(result.data).not.toHaveProperty('status')
  })

  it('rejects a value that is not an identifier at all', () => {
    const result = userFormSchema(true).safeParse({ ...base, roleId: 'not-a-role' })
    expect(result.success).toBe(false)
  })

  it('rejects a scope identifier that is not one', () => {
    const result = userFormSchema(true).safeParse({
      ...base,
      roleId: SEEDED_ROLE_IDS[2],
      scopeType: 'Warehouse',
      scopeId: 'nope',
    })
    expect(result.success).toBe(false)
  })

  it('accepts a scoped assignment whose target is an identifier', () => {
    const result = userFormSchema(true).safeParse({
      ...base,
      roleId: SEEDED_ROLE_IDS[2],
      scopeType: 'Warehouse',
      scopeId: '00000000-0000-0000-0000-0000000000aa',
    })
    expect(result.success).toBe(true)
  })
})

/**
 * Create-mode password policy: exact frontend parity with the backend
 * `CreateUserCommandValidator` (8–128 chars, ≥1 uppercase, ≥1 lowercase, ≥1
 * digit, ≥1 non-alphanumeric). Each failing rule emits its own Arabic message
 * on `['password']`; update mode never applies these rules.
 */
describe('userFormSchema create-mode password policy', () => {
  const parseCreate = (password: string) =>
    userFormSchema(true).safeParse({ ...base, roleId: SEEDED_ROLE_IDS[0], password })

  const passwordMessages = (password: string): string[] => {
    const result = parseCreate(password)
    if (result.success) return []
    return result.error.issues
      .filter((issue) => issue.path[0] === 'password')
      .map((issue) => issue.message)
  }

  // Every value below breaks exactly one rule while satisfying all the others,
  // so each case asserts both rejection and the single, matching Arabic message.
  it.each([
    { label: 'uppercase', password: 'password123!', expected: 'حرف كبير' },
    { label: 'lowercase', password: 'PASSWORD123!', expected: 'حرف صغير' },
    { label: 'digit', password: 'Password!!!', expected: 'رقم' },
    { label: 'special character', password: 'Password123', expected: 'رمز خاص' },
    { label: 'minimum length', password: 'Ab1!xyz', expected: '8 محارف' },
    { label: 'maximum length', password: 'A' + 'a'.repeat(126) + '1!', expected: '128 محرفاً' },
  ])('rejects a password missing only $label with a matching message', ({ password, expected }) => {
    expect(parseCreate(password).success).toBe(false)
    const messages = passwordMessages(password)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(expected)
  })

  it('rejects an all-lowercase eight-character password', () => {
    expect(parseCreate('aaaaaaaa').success).toBe(false)
  })

  it('accepts a strong sample password', () => {
    expect(parseCreate('Password123!').success).toBe(true)
  })

  it('rejects a seven-character password', () => {
    expect(parseCreate('Ab1!xyz').success).toBe(false)
  })

  it('accepts a 128-character password that meets every rule', () => {
    expect(parseCreate('A' + 'a'.repeat(125) + '1!').success).toBe(true)
  })

  it('rejects a 129-character password even when every rule is met', () => {
    expect(parseCreate('A' + 'a'.repeat(126) + '1!').success).toBe(false)
    expect(passwordMessages('A' + 'a'.repeat(126) + '1!')).toHaveLength(1)
  })

  it('leaves update mode unchanged: an empty password is still accepted', () => {
    const result = userFormSchema(false).safeParse({ ...base, roleId: '', password: '' })
    expect(result.success).toBe(true)
  })
})
