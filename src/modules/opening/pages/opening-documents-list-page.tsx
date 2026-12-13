import { useMemo } from 'react'

import { OPENING_DOCUMENT_LIST_ENTRY } from '@/shared/documents/document-route-entries'
import DocumentListPage from '@/shared/documents/pages/document-list-page'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import { useWarehousesQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'

/**
 * Opening-balance document list (e15-t01).
 *
 * The v1 contract models an opening balance as a WarehouseDocument with the
 * `Opening` type, not as a separate resource. This thin module seam binds the
 * shared, scope-aware document transport and list composition to that type;
 * it deliberately does not duplicate a nonexistent opening-specific endpoint.
 */
export default function OpeningDocumentsListPage() {
  const warehouseSelector = useScopedWarehouseSelector()
  // The document projection carries only the warehouse id, so the list needs
  // the same bounded warehouse lookup Receiving and Issue use to show a name
  // instead of a raw UUID. A lookup failure degrades to the shared Arabic
  // fallback, never to the id.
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
      entry={OPENING_DOCUMENT_LIST_ENTRY}
      warehouseSelector={warehouseSelector}
      warehouseDisplayNameById={warehouseDisplayNameById}
    />
  )
}
