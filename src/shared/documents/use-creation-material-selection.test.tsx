import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useCreationMaterialSelection } from './use-creation-material-selection'
import type { Material } from '@/shared/types/catalog.wire-types'

const mocks = vi.hoisted(() => ({
  recheck: vi.fn(),
  search: vi.fn(),
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: { kind: 'enterprise' } }),
}))
vi.mock('@/shared/documents/creation-materials', () => ({
  recheckCreationMaterials: mocks.recheck,
  searchCreationMaterials: mocks.search,
}))
vi.mock('@/shared/selectors/adapters/material-selector', () => ({
  useMaterialSelector: (loader: (query: string) => Promise<Material[]>) => ({
    loadOptions: async (query: string) =>
      (await loader(query)).map((payload) => ({
        value: payload.id,
        label: payload.nameAr,
        payload,
      })),
  }),
}))

const MATERIAL = { id: 'material-a', nameAr: 'مادة', materialKind: 'Durable' } as Material
const context = (warehouseId: string) => ({
  warehouseId,
  documentType: 'Receiving' as const,
  creationFlow: 'CompleteDraft' as const,
})

beforeEach(() => {
  mocks.recheck.mockReset()
  mocks.search.mockReset()
  mocks.recheck.mockResolvedValue([MATERIAL])
  mocks.search.mockResolvedValue({ items: [MATERIAL] })
})

describe('useCreationMaterialSelection', () => {
  it('does not block empty drafts while keeping lookup disabled without valid context', async () => {
    const { result } = renderHook(() => useCreationMaterialSelection(undefined, []))
    expect(result.current.gate.status).toBe('ready')
    expect(result.current.contextReady).toBe(false)
    expect(mocks.recheck).not.toHaveBeenCalled()
  })

  it('sends context-scoped search and exact-ID eligibility recheck', async () => {
    const { result } = renderHook(() =>
      useCreationMaterialSelection(context('warehouse-1'), ['material-a']),
    )

    await waitFor(() => expect(result.current.gate.status).toBe('ready'))
    expect(mocks.recheck).toHaveBeenCalledWith(context('warehouse-1'), ['material-a'])
    await expect(result.current.loadOptions('needle')).resolves.toEqual([
      { value: 'material-a', label: 'مادة', payload: MATERIAL },
    ])
    expect(mocks.search).toHaveBeenCalledWith(context('warehouse-1'), 'needle')
  })

  it('marks omitted IDs ineligible and distinguishes recheck failure', async () => {
    mocks.recheck.mockResolvedValueOnce([])
    const { result, rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useCreationMaterialSelection(context('warehouse-1'), ids),
      { initialProps: { ids: ['material-a'] } },
    )
    await waitFor(() => expect(result.current.gate.status).toBe('invalid'))
    expect(result.current.gate).toMatchObject({ status: 'invalid', materialIds: ['material-a'] })

    mocks.recheck.mockRejectedValueOnce(new Error('offline'))
    rerender({ ids: ['material-b'] })
    await waitFor(() => expect(result.current.gate.status).toBe('error'))
  })

  it('ignores a delayed recheck after switching away from and back to the same warehouse', async () => {
    let finishOld: ((items: Material[]) => void) | undefined
    mocks.recheck
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve
          }),
      )
      .mockResolvedValueOnce([MATERIAL])
    const { result, rerender } = renderHook(
      ({ warehouseId }: { warehouseId: string | undefined }) =>
        useCreationMaterialSelection(warehouseId === undefined ? undefined : context(warehouseId), [
          'material-a',
        ]),
      { initialProps: { warehouseId: 'warehouse-old' as string | undefined } },
    )

    rerender({ warehouseId: undefined })
    rerender({ warehouseId: 'warehouse-old' })
    await waitFor(() => expect(result.current.gate.status).toBe('ready'))
    await act(async () => finishOld?.([]))
    expect(result.current.gate.status).toBe('ready')
    expect(mocks.recheck).toHaveBeenNthCalledWith(2, context('warehouse-old'), ['material-a'])
  })

  it('splits selected IDs into backend-sized batches', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `material-${index}`)
    mocks.recheck.mockImplementation(async (_ctx, batch: string[]) => batch.map((id) => ({ id })))
    const { result } = renderHook(() => useCreationMaterialSelection(context('warehouse-1'), ids))

    await waitFor(() => expect(result.current.gate.status).toBe('ready'))
    expect(mocks.recheck.mock.calls.map(([, batch]) => batch.length)).toEqual([100, 100, 1])
  })
})
