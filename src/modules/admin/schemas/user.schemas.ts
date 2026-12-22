import { z } from 'zod'

import { ROLE_SCOPE_TYPES } from '@/modules/admin/schemas/user-role-scopes.schemas'
import { isUuidLike } from '@/shared/utils/uuid'
import type { CreateUserRequest, UpdateUserRequest } from '@/modules/admin/types/user.types'

/**
 * Create-mode password policy, in exact parity with the backend
 * `CreateUserCommandValidator` (`Application/Users/Create`). Every fluent rule
 * there has exactly one counterpart here — no extra restriction is added. Each
 * carries its own Arabic message so the operator is told precisely which rule a
 * value broke. The server remains the authority and re-checks on submit.
 */
const CREATE_PASSWORD_RULES: ReadonlyArray<{
  isValid: (password: string) => boolean
  message: string
}> = [
  { isValid: (password) => password.length >= 8, message: 'يجب ألّا تقل كلمة المرور عن 8 محارف.' },
  {
    isValid: (password) => password.length <= 128,
    message: 'يجب ألّا تتجاوز كلمة المرور 128 محرفاً.',
  },
  {
    isValid: (password) => /[A-Z]/.test(password),
    message: 'يجب أن تحتوي كلمة المرور على حرف كبير واحد على الأقل.',
  },
  {
    isValid: (password) => /[a-z]/.test(password),
    message: 'يجب أن تحتوي كلمة المرور على حرف صغير واحد على الأقل.',
  },
  {
    isValid: (password) => /[0-9]/.test(password),
    message: 'يجب أن تحتوي كلمة المرور على رقم واحد على الأقل.',
  },
  {
    isValid: (password) => /[^a-zA-Z0-9]/.test(password),
    message: 'يجب أن تحتوي كلمة المرور على رمز خاص واحد على الأقل.',
  },
]

/**
 * One form shape for both account operations.
 *
 * Creation and metadata editing overlap on four fields and differ on four
 * (`password`, `roleId`, `scopeType`, `scopeId`). A single superset shape keeps the
 * form typed without a union: the differing fields stay part of the shape in both
 * modes (the edit dialog seeds them with {@link emptyUserForm}'s defaults), and
 * {@link userFormSchema} adds their semantic checks only in create mode. That is
 * what the backend enforces: `CreateUserController-RequestBody` binds them all,
 * while `UpdateUserController-RequestBody` binds none of them.
 *
 * NO `status` FIELD, deliberately. Neither request body binds one: creation has no
 * status member at all, and suspension is its own operation behind
 * `SetUserStatusController` with its own guards and token revocation. The form used
 * to carry a status select that both write paths silently dropped — an operator who
 * changed it and saved was told the edit succeeded while nothing changed. The status
 * is therefore owned by the list row action and shown nowhere in this dialog.
 *
 * The account's name is entered as the two fields the server actually stores. The
 * backend never composes a single display name, so the generated form's
 * `displayName` had no field to bind to.
 */
export function userFormSchema(isCreate: boolean) {
  const base = z.object({
    email: z.email('البريد الإلكتروني مطلوب.'),
    username: z
      .string()
      .trim()
      .min(1, 'اسم الدخول مطلوب.')
      .max(100, 'يجب ألّا يتجاوز اسم الدخول 100 محرف.'),
    firstName: z
      .string()
      .trim()
      .min(1, 'الاسم الأول مطلوب.')
      .max(125, 'يجب ألّا يتجاوز الاسم الأول 125 محرفاً.'),
    lastName: z
      .string()
      .trim()
      .min(1, 'الاسم العائلة مطلوب.')
      .max(125, 'يجب ألّا يتجاوز اسم العائلة 125 محرفاً.'),
    password: z.string(),
    roleId: z.string().trim(),
    scopeType: z.enum(ROLE_SCOPE_TYPES),
    scopeId: z.string().trim(),
  })

  if (!isCreate) {
    return base
  }

  return base.superRefine((values, context) => {
    for (const rule of CREATE_PASSWORD_RULES) {
      if (!rule.isValid(values.password)) {
        context.addIssue({ code: 'custom', message: rule.message, path: ['password'] })
      }
    }
    if (!isUuidLike(values.roleId)) {
      context.addIssue({ code: 'custom', message: 'يجب اختيار دور صالح.', path: ['roleId'] })
    }
    // Enterprise is expressed as the contract's null identifier; every other scope
    // type requires a real one. Only surfaced once the administrator has touched the
    // picker, so choosing "Warehouse" does not immediately accuse them of not having
    // chosen a warehouse yet.
    if (values.scopeType !== 'Enterprise' && !isUuidLike(values.scopeId)) {
      context.addIssue({
        code: 'custom',
        message: 'يجب اختيار نطاق صالح.',
        path: ['scopeId'],
      })
    }
  })
}

export type UserFormValues = z.infer<ReturnType<typeof userFormSchema>>

/** Empty values for a fresh account. */
export function emptyUserForm(): UserFormValues {
  return {
    email: '',
    username: '',
    firstName: '',
    lastName: '',
    password: '',
    roleId: '',
    scopeType: 'Enterprise',
    scopeId: '',
  }
}

/**
 * Maps validated create values to the exact request body.
 *
 * `scopeId` is the contract's `null` for Enterprise and the chosen UUID otherwise.
 */
export function toCreateUserRequest(values: UserFormValues): CreateUserRequest {
  return {
    email: values.email.trim(),
    username: values.username.trim(),
    firstName: values.firstName.trim(),
    lastName: values.lastName.trim(),
    password: values.password,
    roleId: values.roleId,
    scopeType: values.scopeType,
    scopeId: values.scopeType === 'Enterprise' ? null : values.scopeId,
  }
}

/**
 * Maps validated edit values to the exact request body.
 *
 * Carries no `username` (immutable after creation) and no `status` (its own
 * operation), and `expectedRowVersion` is REQUIRED: `UpdateUserController-RequestBody`
 * binds it with `JsonRequired`, and a stale value is answered with 409
 * `USERS_ROW_VERSION_MISMATCH` so a concurrent save is a conflict to review rather
 * than a silent overwrite.
 */
export function toUpdateUserRequest(values: UserFormValues, rowVersion: number): UpdateUserRequest {
  return {
    email: values.email.trim(),
    firstName: values.firstName.trim(),
    lastName: values.lastName.trim(),
    // The version the form was seeded from: the write is conditional on it, so a
    // concurrent change surfaces as a 409 instead of being overwritten.
    expectedRowVersion: rowVersion,
  }
}
