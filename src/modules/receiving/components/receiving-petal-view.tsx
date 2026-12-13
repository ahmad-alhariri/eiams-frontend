import { DetailField } from '@/shared/layout/detail-field'
import type { ReceivingInfoResponse } from '@/shared/documents/types/document-wire.types'

export interface ReceivingPetalViewProps {
  info: ReceivingInfoResponse
}

/**
 * Read-only ReceivingInfo petal display (e13-t06) rendered inside the shared
 * detail page's `petalSlot`. Values are server-authoritative; the invoice row
 * appears only when the server record carries a reference.
 *
 * v1 is supplier-only, so the petal intentionally hides `نوع الاستلام`: the
 * only receiving kind the first release creates is «توريد من مورد», and
 * surfacing a constant label adds noise without information. The wire contract
 * and `receivingTypeLabelAr` stay untouched — only this read-only view omits
 * the field.
 */
export function ReceivingPetalView({ info }: ReceivingPetalViewProps) {
  const hasInvoice =
    info.supplierInvoiceRef !== undefined &&
    info.supplierInvoiceRef !== null &&
    info.supplierInvoiceRef !== ''
  return (
    <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      <DetailField label="المورد">{info.supplierRef}</DetailField>
      {hasInvoice ? (
        <DetailField label="رقم فاتورة المورد" ltr>
          {info.supplierInvoiceRef}
        </DetailField>
      ) : null}
    </dl>
  )
}
