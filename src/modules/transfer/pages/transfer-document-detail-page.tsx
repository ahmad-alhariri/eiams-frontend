import { useParams } from 'react-router'

import { DetailField } from '@/shared/layout/detail-field'
import DocumentDetailPage from '@/shared/documents/pages/document-detail-page'
import { useDocumentDetailQuery } from '@/shared/documents/use-document-queries'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
import { useWarehouseQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'
import type { TransferInfoResponse } from '@/shared/documents/types/document-wire.types'

/**
 * Transfer document detail (e17-t06).
 *
 * Thin module seam: pins the shared contract-backed detail page to the
 * Transfer route and supplies the read-only TransferInfo petal through
 * `petalSlot` — the shared shell renders spine, lines, attachments, timeline,
 * and the policy-driven lifecycle action bar. The petal query shares the
 * detail cache key with the shell, so no extra round-trip occurs after first
 * load.
 *
 * `transferInfo` is NULLABLE on the real detail projection (see the Issue seam
 * for the reasoning), so an absent petal renders nothing.
 */
export default function TransferDocumentDetailPage() {
  const { documentId } = useParams<{ documentId: string }>()
  const detail = useDocumentDetailQuery(documentId ?? null)
  const document = detail.data

  return (
    <DocumentDetailPage
      capabilityValidation={useWarehouseCapabilityValidation}
      petalSlot={
        document?.transferInfo == null ? null : <TransferPetalView info={document.transferInfo} />
      }
    />
  )
}

function TransferPetalView({ info }: { info: TransferInfoResponse }) {
  // The projection carries the destination warehouse as an id only — there is
  // no display reference on the wire — so the name is resolved through the
  // warehouse module's single-read query (`GET /warehouses/{id}`, the same
  // lookup the count module's `CountWarehouseName` uses). The raw UUID is
  // never shown: a muted placeholder while the read is in flight, a neutral
  // fallback when it fails.
  const warehouseQuery = useWarehouseQuery(info.destinationWarehouseId || undefined)
  return (
    <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      <DetailField label="مستودع الوجهة">
        {warehouseQuery.data !== undefined ? (
          <span>{warehouseQuery.data.name}</span>
        ) : warehouseQuery.isError ? (
          <span className="text-muted-foreground">مستودع غير معروف</span>
        ) : (
          <span className="text-muted-foreground">جارٍ التحميل...</span>
        )}
      </DetailField>
      <DetailField label="سبب التحويل">{info.transferReason}</DetailField>
    </dl>
  )
}
