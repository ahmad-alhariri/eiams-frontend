import { useMemo } from 'react'

import { useWarehousesQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'
import { RECEIVING_DOCUMENT_LIST_ENTRY } from '@/shared/documents/document-route-entries'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import DocumentListPage from '@/shared/documents/pages/document-list-page'

/**
 * Receiving documents list (e13-t02).
 *
 * Thin module seam: pins the shared contract-backed document list to the
 * Receiving type and its detail route, so the module owns its page while the
 * shared page keeps the table, filters, pagination, and error/empty states.
 */
export default function ReceivingDocumentsListPage() {
  const warehouseSelector = useScopedWarehouseSelector()
  // The document list projection carries only `warehouseId`; resolve the
  // display names from the warehouse list already available in this module
  // instead of showing raw UUIDs. `pageSize: 100` bounds this read-only lookup
  // and does not touch the document list's own server-side pagination.
  const warehousesQuery = useWarehousesQuery({ page: 1, pageSize: 100 })
  const warehouseDisplayNameById = useMemo(
    () =>
      Object.fromEntries(
        (warehousesQuery.data?.items ?? []).map((warehouse) => [warehouse.id, warehouse.name]),
      ),
    [warehousesQuery.data],
  )

  return (
    <DocumentListPage
      entry={RECEIVING_DOCUMENT_LIST_ENTRY}
      warehouseSelector={warehouseSelector}
      warehouseDisplayNameById={warehouseDisplayNameById}
    />
  )
}
