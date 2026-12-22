import { useQuery } from '@tanstack/react-query'

import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { custodyService } from '@/modules/custody/services/custody.service'
import { CUSTODY_RESOURCE, custodyQueryKeys } from '@/modules/custody/hooks/use-custody-queries'
import { queryKeys } from '@/shared/services/query-keys'
import type { Custody } from '@/modules/custody/types/custody.types'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { OPERATIONAL_STALE_TIME } from '@/shared/services/query.client'

/**
 * The most list pages the detail-row scan walks before giving up. Ten pages
 * at the wire maximum is a thousand rows; scanning past that turned a
 * missing row into dozens of sequential requests (or an endless loop when
 * the server stopped reporting `totalPages`).
 */
export const MAX_CUSTODY_ROW_SCAN_PAGES = 10

/** Specific Arabic failure when the list carries no paging information. */
export const CUSTODY_ROW_SCAN_NO_PAGINATION_MESSAGE_AR =
  'تعذّر تحديد موقع هذه العهدة: لم تُرجع القائمة معلومات الصفحات. حاول مرة أخرى لاحقاً.'

/** Specific Arabic failure when the bounded scan did not reach the row. */
export const CUSTODY_ROW_SCAN_LIMIT_MESSAGE_AR =
  'تعذّر تحديد موقع هذه العهدة ضمن الصفحات الأولى من القائمة. حاول مرة أخرى لاحقاً.'

/** The two scan-failure messages, for the detail page to surface verbatim. */
export const CUSTODY_ROW_SCAN_FAILURE_MESSAGES_AR: readonly string[] = [
  CUSTODY_ROW_SCAN_NO_PAGINATION_MESSAGE_AR,
  CUSTODY_ROW_SCAN_LIMIT_MESSAGE_AR,
]

/**
 * Single custody row fetch for the detail page (e19-t04). The contract has no
 * `GET /custodies/{id}` and no `custodyId` filter, so the row is resolved
 * client-side from the scoped list: a BOUNDED page scan over the ONE-based
 * `GET /custodies` pages, because the row can sit on ANY page of the list —
 * the scan stops at the first hit, at the last page, or at
 * {@link MAX_CUSTODY_ROW_SCAN_PAGES}. When the server reports no
 * `totalPages` the scan cannot know whether more pages exist, so it fails
 * with a specific Arabic message instead of walking forever. Replaced by a
 * dedicated endpoint when the backend admits one.
 *
 * The scan is SUBJECT-TYPE AGNOSTIC: the detail route serves an Asset row, a
 * serial-tracked durable (`TrackedUnit`) and a quantity-tracked durable
 * (`MaterialQuantity`) alike, and the route carries only the custody id, not
 * the subject kind. `GET /custodies` projects all three kinds under one
 * `custodyId` each (the asset custody id, the tracked unit id, the allocation
 * id), so the scan must not pin `subjectType` to `Asset`: doing so made every
 * durable row linked from the register resolve to `null` (not found) and left
 * durable transfer unreachable in the UI.
 *
 * The key is built with the `queryKeys.scoped` factory (e24-t10 review): the
 * earlier hand-rolled `['custody','row',scope,custodyId]` key matched neither
 * `clearProtectedAuthCache` nor `clearScopedQueries` (both match the `scoped`
 * namespace only) nor `useCustodyInvalidation`, so a row fetched under one
 * user survived sign-out and a scope change.
 */
export function useCustodyRowQuery(custodyId: string | undefined) {
  const scope = useActiveScopeContext()
  return useQuery({
    queryKey:
      custodyId === undefined || scope.activeScopeCacheKey === undefined
        ? queryKeys.unscoped(CUSTODY_RESOURCE, 'row', custodyId)
        : custodyQueryKeys.row(scope.activeScopeCacheKey, custodyId),
    queryFn: async ({ signal }) => {
      // The wire values are built by the shared pagination helper inside the
      // service (`page` is ONE-based, `pageSize` is clamped to the backend's
      // maximum); this only walks the pages.
      for (let pageNumber = 1; pageNumber <= MAX_CUSTODY_ROW_SCAN_PAGES; pageNumber += 1) {
        const page = await custodyService.listCustodies(
          {
            page: pageNumber,
            pageSize: MAX_WIRE_PAGE_SIZE,
          },
          { signal },
        )
        const found = page.items.find((item): item is Custody => item.custodyId === custodyId)
        if (found !== undefined) {
          return found
        }
        if (page.items.length === 0) {
          return null
        }
        if (page.totalPages === null) {
          throw new Error(CUSTODY_ROW_SCAN_NO_PAGINATION_MESSAGE_AR)
        }
        if (pageNumber >= page.totalPages) {
          return null
        }
      }
      throw new Error(CUSTODY_ROW_SCAN_LIMIT_MESSAGE_AR)
    },
    enabled: scope.activeScopeCacheKey !== undefined && custodyId !== undefined,
    staleTime: OPERATIONAL_STALE_TIME,
  })
}
