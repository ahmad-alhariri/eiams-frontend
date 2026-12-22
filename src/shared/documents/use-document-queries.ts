import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { documentService } from '@/shared/documents/document-transport'
import type { ListWarehouseDocumentsQuery } from '@/shared/documents/types/document-wire.types'
import { OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'
import {
  keepPreviousDataInSameScope,
  queryKeys,
  RESOURCES,
  type ScopeCacheKey,
} from '@/shared/services/query-keys'

/** Exported so key predicates elsewhere derive their prefix from the factory's own vocabulary. */
export const DOCUMENT_RESOURCE = RESOURCES.document
const EMPTY_FILTERS = {} as const

/** Contract-derived, stable list filters for the shared document query model. */
export type DocumentListFilters = ListWarehouseDocumentsQuery

type DocumentQueryOptions = {
  enabled?: boolean
}

export const documentQueryKeys = {
  documents: (scope: ScopeCacheKey, filters: DocumentListFilters) =>
    queryKeys.scoped(scope, DOCUMENT_RESOURCE, 'documents', filters),
  document: (scope: ScopeCacheKey, documentId: string) =>
    queryKeys.scoped(scope, DOCUMENT_RESOURCE, 'documents', documentId),
  history: (scope: ScopeCacheKey, documentId: string) =>
    queryKeys.scoped(scope, DOCUMENT_RESOURCE, 'documents', documentId, 'history'),
  policy: (scope: ScopeCacheKey, documentId: string) =>
    queryKeys.scoped(scope, DOCUMENT_RESOURCE, 'documents', documentId, 'policy'),
  transferDestinations: (scope: ScopeCacheKey, documentId: string) =>
    queryKeys.scoped(scope, DOCUMENT_RESOURCE, 'documents', documentId, 'transfer-destinations'),
}

function useActiveScopeCacheKey() {
  return useActiveScopeContext().activeScopeCacheKey
}

/**
 * Invalidates the scoped document-detail branch (detail/history/policy of one
 * document) after a mutation. The scoped key factory guarantees the
 * invalidation only touches this scope. Shared by attachment and lifecycle
 * mutation hooks.
 */
export function useInvalidateDocumentDetail() {
  const queryClient = useQueryClient()
  const { activeScopeCacheKey } = useActiveScopeContext()

  return useCallback(
    async (documentId: string) => {
      if (activeScopeCacheKey === undefined) return

      await queryClient.invalidateQueries({
        queryKey: documentQueryKeys.document(activeScopeCacheKey, documentId),
        exact: false,
      })
    },
    [queryClient, activeScopeCacheKey],
  )
}

export function useDocumentListQuery(
  filters: DocumentListFilters = EMPTY_FILTERS,
  options: DocumentQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    placeholderData: keepPreviousDataInSameScope(scope),
    ...options,
    queryKey:
      scope === undefined
        ? queryKeys.unscoped(DOCUMENT_RESOURCE, 'documents', filters)
        : documentQueryKeys.documents(scope, filters),
    queryFn: () => documentService.listDocuments(filters),
    enabled: scope !== undefined && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

export function useDocumentDetailQuery(
  documentId: string | null,
  options: DocumentQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    ...options,
    queryKey:
      scope === undefined || documentId === null
        ? queryKeys.unscoped(DOCUMENT_RESOURCE, 'documents', documentId)
        : documentQueryKeys.document(scope, documentId),
    queryFn: () => documentService.getDocument(documentId ?? ''),
    enabled: scope !== undefined && documentId !== null && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

export function useDocumentHistoryQuery(
  documentId: string | null,
  options: DocumentQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    ...options,
    queryKey:
      scope === undefined || documentId === null
        ? queryKeys.unscoped(DOCUMENT_RESOURCE, 'documents', documentId, 'history')
        : documentQueryKeys.history(scope, documentId),
    queryFn: () => documentService.getDocumentHistory(documentId ?? ''),
    enabled: scope !== undefined && documentId !== null && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

export function useDocumentPolicyQuery(
  documentId: string | null,
  options: DocumentQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    ...options,
    queryKey:
      scope === undefined || documentId === null
        ? queryKeys.unscoped(DOCUMENT_RESOURCE, 'documents', documentId, 'policy')
        : documentQueryKeys.policy(scope, documentId),
    queryFn: () => documentService.getDocumentPolicy(documentId ?? ''),
    enabled: scope !== undefined && documentId !== null && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

/**
 * The Transfer destination picker's server-authorized list. The endpoint
 * requires a document id (it derives the source warehouse and its site from
 * the document), so the query stays idle until one exists.
 */
export function useTransferDestinationsQuery(
  documentId: string | null,
  options: DocumentQueryOptions = {},
) {
  const scope = useActiveScopeCacheKey()
  return useQuery({
    ...options,
    queryKey:
      scope === undefined || documentId === null
        ? queryKeys.unscoped(DOCUMENT_RESOURCE, 'documents', documentId, 'transfer-destinations')
        : documentQueryKeys.transferDestinations(scope, documentId),
    queryFn: () => documentService.getTransferDestinations(documentId ?? ''),
    enabled: scope !== undefined && documentId !== null && (options.enabled ?? true),
    staleTime: OPERATIONAL_STALE_TIME,
  })
}
