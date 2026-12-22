import { z } from 'zod'

import { documentHeaderSchema } from '@/shared/documents/document-header-form'
import {
  assetLineSchema,
  linesHaveUniqueMaterials,
  quantityLineSchema,
} from '@/shared/documents/schemas/document-lines.schemas'

export const openingQuantityLineSchema = quantityLineSchema.extend({
  openingType: z.enum(['Initial'], 'يجب اختيار نوع الافتتاحية لكل بند.'),
  baseQuantity: z
    .number()
    .refine((value) => Number.isFinite(value) && value > 0, {
      message: 'يجب أن تكون الكمية أكبر من صفر.',
    })
    .optional(),
})

export const openingDocumentFormSchema = z.object({
  header: documentHeaderSchema.extend({
    openingAsOfDate: z.string().min(1, 'تاريخ الرصيد الافتتاحي مطلوب.'),
  }),
  lines: z.array(openingQuantityLineSchema).refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  }),
  assetLines: z.array(assetLineSchema).refine(linesHaveUniqueMaterials, {
    message: 'لا يجوز تكرار المادة نفسها في أكثر من بند.',
  }),
})

export type OpeningDocumentFormValues = z.infer<typeof openingDocumentFormSchema>
