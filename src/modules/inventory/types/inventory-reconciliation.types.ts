import type { Uuid } from '@/shared/types/wire-primitives'

export type InventoryMismatchKind =
  'Drifted' | 'MissingCacheRow' | 'OrphanCacheRow' | 'NegativeLedgerSum'

export interface InventoryBalanceMismatch {
  readonly warehouseId: Uuid
  readonly warehouseCode: string
  readonly warehouseName: string
  readonly materialId: Uuid
  readonly materialCode: string
  readonly materialNameAr: string
  readonly kind: InventoryMismatchKind
  readonly balanceId: Uuid | null
  readonly cachedQuantity: number | null
  readonly ledgerQuantity: number
  readonly difference: number
  readonly movementCount: number
  readonly balanceRowVersion: number | null
  readonly lastMovementPostedAtUtc: string | null
}

export interface InventoryBalanceMismatchPage {
  readonly items: ReadonlyArray<InventoryBalanceMismatch>
  readonly page: number
  readonly pageSize: number
  readonly totalItems: number
  readonly totalPages: number
  readonly summary: {
    readonly totalKeysCompared: number
    readonly matchedCount: number
    readonly mismatchCount: number
    readonly negativeLedgerSumCount: number
    readonly orphanZeroCount: number
  }
}

export interface InventoryBalanceRepairItem {
  readonly warehouseId: Uuid
  readonly materialId: Uuid
  readonly kind: InventoryMismatchKind
  readonly expectedCachedQuantity: number | null
  readonly expectedRowVersion: number | null
  readonly expectedLedgerQuantity: number
}

export interface InventoryBalanceRepairResult {
  readonly items: ReadonlyArray<{
    readonly warehouseId: Uuid
    readonly materialId: Uuid
    readonly beforeQuantity: number | null
    readonly afterQuantity: number
    readonly rowVersion: number
  }>
}
