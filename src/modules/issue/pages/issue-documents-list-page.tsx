import { useMemo } from 'react'

import { useWarehousesQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'
import { ISSUE_DOCUMENT_LIST_ENTRY } from '@/shared/documents/document-route-entries'
import { useScopedWarehouseSelector } from '@/shared/scopes/use-scoped-warehouse-selector'
import DocumentListPage from '@/shared/documents/pages/document-list-page'

/**
 * Issue documents list (e16-t02).
 *
 * Thin module seam: pins the shared contract-backed document list to the
 * Issue type and its detail/create routes. The shared page keeps the table,
 * filters, pagination, and error/empty states; reads ride the shared,
 * scope-aware document transport — no issue-specific endpoint or service.
 */
export default function IssueDocumentsListPage() {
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
      entry={ISSUE_DOCUMENT_LIST_ENTRY}
      warehouseSelector={warehouseSelector}
      warehouseDisplayNameById={warehouseDisplayNameById}
    />
  )
}
