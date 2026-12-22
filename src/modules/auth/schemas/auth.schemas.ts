import { z } from 'zod'

export const loginSchema = z.object({
  username: z
    .string()
    .min(1, 'اسم المستخدم مطلوب.')
    .max(100, 'يجب ألا يتجاوز اسم المستخدم 100 محرف.')
    // Mirrors LoginUserCommandValidator: after trim/lowercase normalization every
    // character must be <= U+007F. Validation only — the submitted value is
    // unchanged, and the server applies its own normalization.
    .refine(
      (value) => Array.from(value.trim().toLowerCase()).every((char) => char.charCodeAt(0) <= 0x7f),
      'يجب أن يحتوي اسم المستخدم على أحرف إنجليزية (ASCII) فقط.',
    ),
  password: z
    .string()
    .min(8, 'يجب أن تتكون كلمة المرور من 8 محارف على الأقل.')
    .max(128, 'يجب ألا تتجاوز كلمة المرور 128 محرف.'),
})

export type LoginFormValues = z.infer<typeof loginSchema>
