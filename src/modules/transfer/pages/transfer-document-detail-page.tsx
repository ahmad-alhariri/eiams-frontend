import type { ReactNode } from 'react'
import { useParams } from 'react-router'

import { TransferDestinationEditor } from '@/modules/transfer/components/transfer-destination-editor'
import { resolveTransferDestinationLabel } from '@/modules/transfer/components/transfer-destination-label'
import { DetailField } from '@/shared/layout/detail-field'
import DocumentDetailPage from '@/shared/documents/pages/document-detail-page'
import { DocumentConflictDialog } from '@/shared/documents/document-conflict-dialog'
import { useDocumentLifecyclePermissions } from '@/shared/documents/use-document-permissions'
import { useDocumentConflictRecovery } from '@/shared/documents/use-document-conflict-recovery'
import {
  useDocumentDetailQuery,
  useTransferDestinationsQuery,
} from '@/shared/documents/use-document-queries'
import { useWarehouseCapabilityValidation } from '@/modules/warehouse/hooks/use-warehouse-capability-validation'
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
  const { isActionPermitted } = useDocumentLifecyclePermissions(document?.documentType)
  // The petal editor is mounted through `petalSlot` from outside the shared
  // page, so it cannot reach that page's internal conflict coordinator. This
  // page owns the same coordinator (same query keys → one fetch) for its own
  // 409 recovery dialog.
  const conflictRecovery = useDocumentConflictRecovery(documentId ?? null)

  // The document-scoped destination picker had no production mount: the
  // creation form has no document id, and the detail page rendered the petal
  // read-only. A Draft the server advertises `Edit` for now mounts the real
  // editor; every other state keeps the read-only presentation.
  let petalSlot: ReactNode = null
  if (document !== undefined) {
    if (
      document.documentStatus === 'Draft' &&
      documentId !== undefined &&
      isActionPermitted('Edit')
    ) {
      petalSlot = (
        <TransferDestinationEditor
          documentId={documentId}
          document={document}
          onConflict={conflictRecovery.reportConflict}
        />
      )
    } else if (document.transferInfo != null) {
      petalSlot = <TransferPetalView documentId={documentId} info={document.transferInfo} />
    }
  }

  return (
    <>
      <DocumentDetailPage
        capabilityValidation={useWarehouseCapabilityValidation}
        petalSlot={petalSlot}
      />
      {conflictRecovery.conflict.active ? (
        <DocumentConflictDialog
          isRefreshing={conflictRecovery.conflict.isRefreshing}
          onRecover={() => void conflictRecovery.recover()}
          onDismiss={conflictRecovery.dismiss}
        />
      ) : null}
    </>
  )
}

function TransferPetalView({
  documentId,
  info,
}: {
  documentId: string | undefined
  info: TransferInfoResponse
}) {
  // The projection carries the destination warehouse as an id only — there is
  // no display reference on the wire. The name is resolved through the
  // document-scoped destination list, whose authorization is exactly
  // `document.view` + source-warehouse access: the same permissions this page
  // already requires. `GET /warehouses/{id}` is deliberately NOT read here:
  // it needs `warehouse.view`, which a Site transfer approver
  // (`document.view` + `document.transfer.post`) does not hold, so the petal
  // used to collapse to «مستودع غير معروف» for the very actor approving the
  // transfer. The raw UUID is never shown: a muted placeholder while the list
  // loads, and a neutral fallback when the id is absent (e.g. the destination
  // was deactivated after drafting) or the read fails.
  const destinationsQuery = useTransferDestinationsQuery(documentId ?? null)
  const destination = resolveTransferDestinationLabel(
    destinationsQuery.data,
    info.destinationWarehouseId,
    destinationsQuery.isPending,
  )
  return (
    <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      <DetailField label="مستودع الوجهة">
        <span className={destination.resolved ? undefined : 'text-muted-foreground'}>
          {destination.label}
        </span>
      </DetailField>
      <DetailField label="سبب التحويل">{info.transferReason}</DetailField>
    </dl>
  )
}
