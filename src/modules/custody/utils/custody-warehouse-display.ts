import type { Custody } from '@/modules/custody/types/custody.types'

/** Arabic fallback for a custody whose asset currently has no warehouse. */
export const CUSTODY_UNKNOWN_WAREHOUSE_AR = 'غير محدد'

/**
 * The warehouse label of a custody row. `warehouseName` is null when the
 * subject's asset currently has no warehouse (the server serves such rows only
 * to enterprise-scoped actors without a warehouse filter), so no custody
 * surface may ever render the raw `null`.
 */
export function formatCustodyWarehouse(
  custody: Pick<Custody, 'warehouseName'> | null | undefined,
): string {
  const name = custody?.warehouseName?.trim()
  return name === undefined || name === '' ? CUSTODY_UNKNOWN_WAREHOUSE_AR : name
}
