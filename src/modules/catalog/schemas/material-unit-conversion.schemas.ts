import { z } from 'zod'

import type {
  CreateMaterialUnitConversionRequest,
  UpdateMaterialUnitConversionRequest,
} from '@/modules/catalog/types/catalog.types'

/**
 * `factor` is a JSON NUMBER on the wire (`"factor":12.000000`), even though the
 * column is `DECIMAL(18,6)`. Keep `number`: a string here would fail JSON
 * binding against the `decimal Factor` the controllers declare.
 */
const POSITIVE_NUMBER = z
  .number({ message: 'أدخل عامل تحويل رقميًا.' })
  .positive('يجب أن يكون عامل التحويل أكبر من صفر.')

/**
 * Status is read-only response metadata. These form values only carry a source
 * unit for creation and the numeric factor edited by the lifecycle commands.
 */
export const materialUnitConversionSchema = z.object({
  fromUnitId: z.string('اختر وحدة قياس بديلة صالحة.').uuid('اختر وحدة قياس بديلة صالحة.'),
  factor: POSITIVE_NUMBER,
})

export type MaterialUnitConversionFormValues = z.infer<typeof materialUnitConversionSchema>

/**
 * `POST /catalog/materials/{materialId}/unit-conversions` body — all three
 * members `[JsonRequired]`. `toBaseUnitId` is the material's own base unit and
 * is supplied by the caller from the material, never chosen in the form.
 */
export function toCreateMaterialUnitConversionRequest(
  values: MaterialUnitConversionFormValues,
  toBaseUnitId: string,
): CreateMaterialUnitConversionRequest {
  return {
    fromUnitId: values.fromUnitId,
    toBaseUnitId: toBaseUnitId as CreateMaterialUnitConversionRequest['toBaseUnitId'],
    factor: values.factor,
  }
}

/**
 * Factor and optimistic-concurrency token for PUT. The token is copied from
 * the conversion snapshot the user opened; never fetch a newer version here.
 */
export function toUpdateMaterialUnitConversionRequest(
  values: MaterialUnitConversionFormValues,
  expectedRowVersion: number,
): UpdateMaterialUnitConversionRequest {
  return {
    factor: values.factor,
    expectedRowVersion,
  }
}
