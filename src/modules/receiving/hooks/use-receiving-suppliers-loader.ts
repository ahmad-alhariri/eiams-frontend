import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import {
  receivingService,
  type SupplierSuggestion,
} from '@/modules/receiving/services/receiving.service'
import type { OptionLoader } from '@/shared/selectors/selector-adapter'
import { OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'
import { queryKeys, RESOURCES, type ScopeCacheKey } from '@/shared/services/query-keys'

const RECEIVING_RESOURCE = RESOURCES.receiving

/** The contract's maximum suggestion query length (`GetSupplierSuggestionsQueryValidator`). */
const SUPPLIER_SEARCH_MAX_LENGTH = 200

export const receivingQueryKeys = {
  suppliers: (scope: ScopeCacheKey, search: string) =>
    queryKeys.scoped(scope, RECEIVING_RESOURCE, 'suppliers', search),
}

export interface ReceivingSuppliersLoaderResult {
  /**
   * AsyncSelect-compatible suggestion loader for the receiving petal. Each
   * query runs through the shared query client (`fetchQuery`), so repeated
   * searches reuse the cached response within the operational stale window
   * and concurrent identical queries deduplicate into one request.
   */
  loadOptions: OptionLoader<SupplierSuggestion>
  /** False until the session has an active scope; callers disable the control. */
  scopeReady: boolean
}

/**
 * Scope-bound supplier suggestions for the receiving petal.
 *
 * AsyncSelect owns debouncing (300ms); this loader stays inert until a session
 * scope is active, so the petal never offers suppliers outside the active
 * scope. The endpoint has no minimum search length (the validator caps only
 * the maximum), so an empty query is valid and returns the first page of
 * distinct names — the petal's `minQueryLength=0` picker browses on open.
 *
 * Each suggestion carries the supplier NAME the draft write stores as
 * `supplier_ref`; the combobox commits that name, and a typed name binds the
 * same way whether or not it appears in the suggestions.
 *
 * Suppliers are operational (not master) data — an active count session may
 * hide them — so responses use the operational stale window.
 */
export function useReceivingSuppliersLoader(): ReceivingSuppliersLoaderResult {
  const queryClient = useQueryClient()
  const { activeScopeCacheKey } = useActiveScopeContext()
  const scopeReady = activeScopeCacheKey !== undefined

  const loadOptions = useCallback<OptionLoader<SupplierSuggestion>>(
    async (query) => {
      // Capped at the contract's maximum: a longer query is a guaranteed 400.
      // An empty query is valid: the endpoint treats it as unfiltered, which
      // powers browsing the picker on open (the petal sets minQueryLength=0).
      const trimmed = query.trim().slice(0, SUPPLIER_SEARCH_MAX_LENGTH)
      if (activeScopeCacheKey === undefined) {
        return []
      }
      const suppliers = await queryClient.fetchQuery({
        queryKey: receivingQueryKeys.suppliers(activeScopeCacheKey, trimmed),
        queryFn: ({ signal }) => receivingService.searchReceivingSuppliers(trimmed, { signal }),
        staleTime: OPERATIONAL_STALE_TIME,
      })
      return suppliers.map((supplier) => ({ value: supplier.name, label: supplier.name }))
    },
    [activeScopeCacheKey, queryClient],
  )

  return { loadOptions, scopeReady }
}
