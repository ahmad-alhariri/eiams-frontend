import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import type { Material } from '@/shared/types/catalog.wire-types'
import {
  useMaterialSelector,
  type MaterialLoader,
} from '@/shared/selectors/adapters/material-selector'
import {
  recheckCreationMaterials,
  searchCreationMaterials,
  type CreationMaterialContext,
} from '@/shared/documents/creation-materials'

export type CreationMaterialGate =
  | { readonly status: 'ready' }
  | { readonly status: 'unknown'; readonly messageAr: string }
  | {
      readonly status: 'invalid'
      readonly messageAr: string
      readonly materialIds: readonly string[]
    }
  | { readonly status: 'error'; readonly messageAr: string }

const UNKNOWN: CreationMaterialGate = {
  status: 'unknown',
  messageAr: 'جارٍ التحقق من أهلية المواد المختارة في سياق المستند الحالي.',
}
const READY: CreationMaterialGate = { status: 'ready' }
const UNKNOWN_ERROR: CreationMaterialGate = {
  status: 'error',
  messageAr: 'تعذر التحقق من أهلية المواد؛ أعد المحاولة قبل حفظ المسودة.',
}

/** Context-bound search and bounded exact-id recheck for a new document form. */
export function useCreationMaterialSelection(
  context: CreationMaterialContext | undefined,
  materialIds: readonly string[],
  filter?: (material: Material) => boolean,
  verificationKey = '',
) {
  const { activeScopeCacheKey } = useActiveScopeContext()
  const scopeReady = activeScopeCacheKey !== undefined
  const warehouseId = context?.warehouseId
  const documentType = context?.documentType
  const creationFlow = context?.creationFlow
  const stableContext = useMemo(
    () =>
      warehouseId === undefined || documentType === undefined || creationFlow === undefined
        ? undefined
        : { warehouseId, documentType, creationFlow },
    [warehouseId, documentType, creationFlow],
  )
  const idsSignature = JSON.stringify([...new Set(materialIds.filter((id) => id !== ''))].sort())
  const ids = useMemo(() => JSON.parse(idsSignature) as string[], [idsSignature])
  const scopeKey = JSON.stringify(activeScopeCacheKey ?? null)
  const contextKey =
    stableContext === undefined || !scopeReady
      ? ''
      : JSON.stringify([
          scopeKey,
          stableContext.warehouseId,
          stableContext.documentType,
          stableContext.creationFlow,
          ids,
          verificationKey,
        ])
  const [verification, setVerification] = useState<{ key: string; gate: CreationMaterialGate }>({
    key: '',
    gate: UNKNOWN,
  })
  const generation = useRef(0)
  const loadMaterials = useCallback<MaterialLoader>(
    async (query) => {
      const current = stableContext
      if (!scopeReady || current === undefined || current.warehouseId === '') return []
      const page = await searchCreationMaterials(current, query)
      return page.items.filter((material) => filter === undefined || filter(material))
    },
    [filter, scopeReady, stableContext],
  )
  const selector = useMaterialSelector(loadMaterials)

  useEffect(() => {
    const requestGeneration = ++generation.current
    if (contextKey === '' || ids.length === 0 || stableContext === undefined) return
    void (async () => {
      try {
        const eligible = new Set<string>()
        for (let offset = 0; offset < ids.length; offset += 100) {
          const chunk = ids.slice(offset, offset + 100)
          const result = await recheckCreationMaterials(stableContext, chunk)
          result
            .filter((material) => filter === undefined || filter(material))
            .forEach((material) => eligible.add(material.id))
        }
        if (generation.current !== requestGeneration) return
        const invalid = ids.filter((id) => !eligible.has(id))
        setVerification({
          key: contextKey,
          gate:
            invalid.length === 0
              ? { status: 'ready' }
              : {
                  status: 'invalid',
                  messageAr:
                    'بعض المواد المختارة غير مؤهلة في هذا المستودع أو نوع المستند. أزلها أو اختر مادة مؤهلة.',
                  materialIds: invalid,
                },
        })
      } catch {
        if (generation.current === requestGeneration) {
          setVerification({ key: contextKey, gate: UNKNOWN_ERROR })
        }
      }
    })()
    return () => {
      if (generation.current === requestGeneration) generation.current += 1
    }
  }, [contextKey, ids, filter, stableContext])

  const gate =
    ids.length === 0
      ? READY
      : contextKey === ''
        ? UNKNOWN
        : verification.key === contextKey
          ? verification.gate
          : UNKNOWN
  return {
    ...selector,
    scopeReady,
    gate,
    requestKey: contextKey,
    contextReady: stableContext !== undefined && scopeReady && stableContext.warehouseId !== '',
  }
}
