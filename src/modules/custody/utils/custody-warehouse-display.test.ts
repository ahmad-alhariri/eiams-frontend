import { describe, expect, it } from 'vitest'

import { CUSTODY_UNKNOWN_WAREHOUSE_AR, formatCustodyWarehouse } from './custody-warehouse-display'

describe('formatCustodyWarehouse', () => {
  it('returns the served warehouse name unchanged', () => {
    expect(formatCustodyWarehouse({ warehouseName: 'المستودع المركزي' })).toBe('المستودع المركزي')
  })

  it('falls back to the Arabic placeholder when the asset has no warehouse', () => {
    expect(formatCustodyWarehouse({ warehouseName: null })).toBe(CUSTODY_UNKNOWN_WAREHOUSE_AR)
    expect(CUSTODY_UNKNOWN_WAREHOUSE_AR).toBe('غير محدد')
  })

  it('falls back for a missing row or a blank name instead of rendering an empty cell', () => {
    expect(formatCustodyWarehouse(null)).toBe(CUSTODY_UNKNOWN_WAREHOUSE_AR)
    expect(formatCustodyWarehouse(undefined)).toBe(CUSTODY_UNKNOWN_WAREHOUSE_AR)
    expect(formatCustodyWarehouse({ warehouseName: '   ' })).toBe(CUSTODY_UNKNOWN_WAREHOUSE_AR)
  })
})
