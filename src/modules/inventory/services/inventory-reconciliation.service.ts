import type { ApiTransport } from '@/shared/api/api-transport'
import { apiTransport } from '@/shared/api/transport'
import type {
  InventoryBalanceMismatchPage,
  InventoryBalanceRepairItem,
  InventoryBalanceRepairResult,
} from '@/modules/inventory/types/inventory-reconciliation.types'

const MISMATCHES_PATH = '/inventory/balances/mismatches'
const REPAIR_PATH = '/inventory/balances/repair'
const EXPORT_PATH = '/inventory/balances/mismatches/export'

export interface MismatchQuery {
  readonly warehouseId?: string
  readonly materialId?: string
  readonly page: number
  readonly pageSize: number
}

export function createInventoryReconciliationService(transport: ApiTransport) {
  return {
    list(query: MismatchQuery): Promise<InventoryBalanceMismatchPage> {
      return transport.request<InventoryBalanceMismatchPage>({
        path: MISMATCHES_PATH,
        method: 'GET',
        query: {
          page: query.page,
          pageSize: query.pageSize,
          ...(query.warehouseId === undefined ? {} : { warehouseId: query.warehouseId }),
          ...(query.materialId === undefined ? {} : { materialId: query.materialId }),
        },
      })
    },
    exportCsv(filters: Pick<MismatchQuery, 'warehouseId' | 'materialId'>): Promise<Blob> {
      return transport.requestBlob({
        path: EXPORT_PATH,
        method: 'GET',
        query: { ...filters, format: 'csv' },
      })
    },
    repair(items: ReadonlyArray<InventoryBalanceRepairItem>, reason: string) {
      return transport.request<
        InventoryBalanceRepairResult,
        {
          items: ReadonlyArray<InventoryBalanceRepairItem>
          reason: string
          confirmed: true
        }
      >({
        path: REPAIR_PATH,
        method: 'POST',
        body: { items, reason, confirmed: true },
      })
    },
  }
}

export const inventoryReconciliationService = createInventoryReconciliationService(apiTransport)
