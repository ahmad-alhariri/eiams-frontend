import type { Material } from '@/shared/types/catalog.wire-types'

import {
  createEntitySelectorAdapter,
  useScopedEntityOptions,
  type EntityLoader,
  type EntitySelectorAdapter,
  type EntitySelectorResult,
} from '@/shared/selectors/selector-adapter'

export type MaterialLoader = EntityLoader<Material>

/**
 * Material selector adapter: the option label shows BOTH the Arabic name and
 * the catalog code, so a user who knows a material by its code can recognise it
 * in the dropdown (and the typed-code substring is highlighted by AsyncSelect).
 * The full entity stays in `payload` for the editors' derived fields, and
 * inactive materials are disabled. Typed against the full `Material` contract
 * entity — no dedicated MaterialReference type exists.
 *
 * `value` is the catalog entity id, `id`; `materialId` was the frozen generated
 * snapshot's fiction and no catalog projection carries it.
 */
const materialAdapter: EntitySelectorAdapter<Material> = createEntitySelectorAdapter<Material>({
  toOption: (material) => ({
    value: material.id,
    label: `${material.nameAr} (${material.code})`,
    disabled: material.status !== 'Active',
    payload: material,
  }),
})

/**
 * Scope-ready material selector. Injected loaders keep the component free of
 * HTTP concerns; see {@link useScopedEntityOptions} for normalization behaviour.
 */
export function useMaterialSelector(loadMaterials: MaterialLoader): EntitySelectorResult<Material> {
  const loadOptions = useScopedEntityOptions(materialAdapter, loadMaterials)
  return { options: materialAdapter, loadOptions }
}
