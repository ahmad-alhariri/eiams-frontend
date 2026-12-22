import type { TransferDestinationResponse } from '@/shared/documents/types/document-wire.types'

/** Muted placeholder while the authorized destination list is in flight. */
export const LOADING_TRANSFER_DESTINATION_LABEL_AR = 'جارٍ التحميل...'

/**
 * Neutral Arabic fallback for a destination the authorized list cannot name
 * (deactivated after drafting, read failed, or not loaded yet). It carries no
 * identity, so a raw UUID is never rendered in its place.
 */
export const UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR = 'مستودع محدد'

export interface TransferDestinationLabel {
  /** Text safe to show: a name, a muted placeholder, or the neutral fallback. Never an id. */
  label: string
  /** True only when the authorized list named this destination. */
  resolved: boolean
}

/**
 * Resolves a Transfer destination warehouse id to a display label using ONLY
 * the records of `GET /warehouse-documents/{documentId}/transfer-destinations`.
 *
 * That read is authorized by `document.view` plus access to the document's
 * source warehouse, so every actor who can open the document can resolve the
 * name. `GET /warehouses/{id}` is deliberately not a fallback: it needs
 * `warehouse.view`, which a Site transfer approver
 * (`document.view` + `document.transfer.post`) does not hold, and a denied read
 * used to turn the petal into «مستودع غير معروف».
 */
export function resolveTransferDestinationLabel(
  destinations: readonly TransferDestinationResponse[] | undefined,
  destinationWarehouseId: string,
  isPending: boolean,
): TransferDestinationLabel {
  if (destinationWarehouseId === '') {
    return { label: UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR, resolved: false }
  }
  const match = destinations?.find((destination) => destination.id === destinationWarehouseId)
  if (match !== undefined) {
    return { label: match.name, resolved: true }
  }
  return {
    label: isPending
      ? LOADING_TRANSFER_DESTINATION_LABEL_AR
      : UNRESOLVED_TRANSFER_DESTINATION_LABEL_AR,
    resolved: false,
  }
}
