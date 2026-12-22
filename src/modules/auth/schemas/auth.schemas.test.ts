import { describe, expect, it } from 'vitest'

import { loginSchema } from '@/modules/auth/schemas/auth.schemas'

describe('loginSchema', () => {
  it('accepts the contract password bounds without transforming credentials', () => {
    const password = `  ${'a'.repeat(124)}  `
    const result = loginSchema.safeParse({ username: ' warehouse.keeper ', password })

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data).toEqual({ username: ' warehouse.keeper ', password })
    }
  })

  it('accepts the inclusive 8 and 128 character password bounds', () => {
    expect(
      loginSchema.safeParse({ username: 'warehouse.keeper', password: 'a'.repeat(8) }).success,
    ).toBe(true)
    expect(
      loginSchema.safeParse({ username: 'warehouse.keeper', password: 'a'.repeat(128) }).success,
    ).toBe(true)
  })

  it('enforces the contract username and password bounds with Arabic messages', () => {
    const missingUsername = loginSchema.safeParse({ username: '', password: 'password' })
    const shortPassword = loginSchema.safeParse({
      username: 'warehouse.keeper',
      password: '1234567',
    })
    const longPassword = loginSchema.safeParse({
      username: 'warehouse.keeper',
      password: 'a'.repeat(129),
    })
    const longUsername = loginSchema.safeParse({
      username: 'u'.repeat(101),
      password: 'password',
    })

    expect(missingUsername.error?.issues[0]?.message).toBe('اسم المستخدم مطلوب.')
    expect(shortPassword.error?.issues[0]?.message).toBe(
      'يجب أن تتكون كلمة المرور من 8 محارف على الأقل.',
    )
    expect(longPassword.error?.issues[0]?.message).toBe('يجب ألا تتجاوز كلمة المرور 128 محرف.')
    expect(longUsername.error?.issues[0]?.message).toBe('يجب ألا يتجاوز اسم المستخدم 100 محرف.')
  })

  it('rejects Arabic and other non-ASCII usernames with an Arabic ASCII-only message', () => {
    // Mirrors LoginUserCommandValidator: the ASCII check runs on the
    // trimmed/lowercased username, so surrounding whitespace cannot bypass it.
    for (const username of ['مستخدم', 'usér.keeper', '  مستخدم  ']) {
      const result = loginSchema.safeParse({ username, password: 'password' })

      expect(result.success).toBe(false)
      expect(result.error?.issues[0]?.message).toBe(
        'يجب أن يحتوي اسم المستخدم على أحرف إنجليزية (ASCII) فقط.',
      )
      expect(result.error?.issues[0]?.path).toEqual(['username'])
    }
  })

  it('accepts a valid ASCII username with surrounding whitespace and uppercase, untransformed', () => {
    const result = loginSchema.safeParse({
      username: '  WAREHOUSE.KEEPER  ',
      password: 'password',
    })

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.username).toBe('  WAREHOUSE.KEEPER  ')
    }
    expect(
      loginSchema.safeParse({ username: 'warehouse.keeper_01', password: 'password' }).success,
    ).toBe(true)
  })
})
