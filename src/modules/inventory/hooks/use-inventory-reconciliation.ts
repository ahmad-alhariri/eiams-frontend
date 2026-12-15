import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { inventoryReconciliationService } from '@/modules/inventory/services/inventory-reconciliation.service'
import type { MismatchQuery } from '@/modules/inventory/services/inventory-reconciliation.service'
import type { InventoryBalanceRepairItem } from '@/modules/inventory/types/inventory-reconciliation.types'
import { OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'
import { invalidateScopedQueries } from '@/shared/services/query-keys'

export function useInventoryMismatchesQuery(query: MismatchQuery) {
  const scope = useActiveScopeContext().activeScopeCacheKey
  return useQuery({
    queryKey: ['inventory-reconciliation', scope, query],
    queryFn: () => inventoryReconciliationService.list(query),
    enabled: scope !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}

export function useInventoryBalanceRepairMutation() {
  const queryClient = useQueryClient()
  const scope = useActiveScopeContext().activeScopeCacheKey
  return useMutation({
    mutationFn: ({
      items,
      reason,
    }: {
      items: ReadonlyArray<InventoryBalanceRepairItem>
      reason: string
    }) => inventoryReconciliationService.repair(items, reason),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['inventory-reconciliation'] })
      if (scope !== undefined) invalidateScopedQueries(queryClient, scope)
    },
  })
}
