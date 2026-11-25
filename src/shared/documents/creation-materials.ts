import type { ApiPage } from '@/shared/api/api-contracts'
import type { RequestContext } from '@/shared/api/api-transport'
import { apiTransport } from '@/shared/api/transport'
import type { DocumentType } from '@/shared/documents/types/document-wire.types'
import type { Material } from '@/shared/types/catalog.wire-types'

export type WarehouseDocumentCreationFlow = 'CompleteDraft' | 'Adjustment'

export interface CreationMaterialContext {
  readonly warehouseId: string
  readonly documentType: DocumentType
  readonly creationFlow: WarehouseDocumentCreationFlow
}

const PATH = '/warehouse-documents/creation-materials'

export function searchCreationMaterials(
  context: CreationMaterialContext,
  search: string,
  requestContext?: RequestContext,
): Promise<ApiPage<Material>> {
  return apiTransport.requestPage<Material>({
    path: PATH,
    method: 'GET',
    query: {
      warehouseId: context.warehouseId,
      documentType: context.documentType,
      creationFlow: context.creationFlow,
      search: search.trim(),
      page: 1,
      pageSize: 20,
    },
    ...(requestContext?.signal === undefined ? {} : { signal: requestContext.signal }),
  })
}

export async function recheckCreationMaterials(
  context: CreationMaterialContext,
  materialIds: readonly string[],
): Promise<readonly Material[]> {
  if (materialIds.length > 100 || new Set(materialIds).size !== materialIds.length) {
    throw new Error('Creation material recheck accepts at most 100 distinct ids.')
  }
  return apiTransport.request<readonly Material[], { readonly materialIds: readonly string[] }>({
    path: `${PATH}/recheck`,
    method: 'POST',
    query: {
      warehouseId: context.warehouseId,
      documentType: context.documentType,
      creationFlow: context.creationFlow,
    },
    body: { materialIds },
  })
}
