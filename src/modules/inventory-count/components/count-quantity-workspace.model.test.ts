import { describe, expect, it } from 'vitest'

import { countLineDraftField, countLinePageStats } from './count-quantity-workspace.model'
import type { InventoryCountLine } from '@/modules/inventory-count/types/inventory-count.types'

function line(snapshotQuantity: number, id: string): InventoryCountLine {
  return {
    id,
    materialId: `m-${id}`,
    assetId: null,
    snapshotQuantity,
    actualQuantity: null,
    difference: 0,
    varianceReason: null,
  }
}

describe('countLineDraftField', () => {
  it('addresses a row of the page draft array by index', () => {
    expect(countLineDraftField('actualQuantity', 0)).toBe('lines.0.actualQuantity')
    expect(countLineDraftField('reason', 12)).toBe('lines.12.reason')
  })
})

describe('countLinePageStats', () => {
  it('reports zeros for an empty page', () => {
    expect(countLinePageStats([], [])).toEqual({
      countedCount: 0,
      varianceCount: 0,
      totalVariance: 0,
    })
  })

  it('counts only the rows on the current page that hold a usable quantity', () => {
    const stats = countLinePageStats(
      [line(10, 'L1'), line(5, 'L2')],
      [
        { actualQuantity: '8', reason: '' },
        { actualQuantity: '', reason: '' },
      ],
    )

    expect(stats).toEqual({ countedCount: 1, varianceCount: 1, totalVariance: -2 })
  })

  it('excludes rejected entries from both counters and the variance sum', () => {
    const stats = countLinePageStats([line(10, 'L1')], [{ actualQuantity: 'abc', reason: '' }])
    expect(stats).toEqual({ countedCount: 0, varianceCount: 0, totalVariance: 0 })
  })

  it('excludes over-precise entries and counts an entered zero with trailing zeros', () => {
    const stats = countLinePageStats(
      [line(10, 'L1'), line(5, 'L2'), line(2, 'L3')],
      [
        { actualQuantity: '1.2345', reason: '' },
        { actualQuantity: '0.0000', reason: '' },
        { actualQuantity: '999999999.9990000001', reason: '' },
      ],
    )
    expect(stats).toEqual({ countedCount: 1, varianceCount: 1, totalVariance: -5 })
  })

  it('treats a matching quantity as counted but not a variance', () => {
    const stats = countLinePageStats([line(10, 'L1')], [{ actualQuantity: '10', reason: '' }])
    expect(stats).toEqual({ countedCount: 1, varianceCount: 0, totalVariance: 0 })
  })

  it('survives a draft array shorter than the page', () => {
    const stats = countLinePageStats(
      [line(10, 'L1'), line(4, 'L2')],
      [{ actualQuantity: '2', reason: '' }],
    )
    expect(stats).toEqual({ countedCount: 1, varianceCount: 1, totalVariance: -8 })
  })
})
