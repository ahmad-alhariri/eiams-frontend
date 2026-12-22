import type { ApiPage } from '@/shared/api/api-contracts'
import type { ApiTransport, RequestContext } from '@/shared/api/api-transport'
import { withSignal } from '@/shared/api/api-transport'
import { apiTransport } from '@/shared/api/transport'
import { MAX_WIRE_PAGE_SIZE, toWireOneBasedPaginationParams } from '@/shared/api/pagination'
import type { ReturnEligibleItem } from '@/modules/custody/types/return.types'

const RETURN_ELIGIBLE_ITEMS_PATH = '/returns/eligible-items'

/**
 * The most eligible-items pages one read walks. Ten pages at the wire maximum
 * is a thousand returnable subjects of one Issue; past that the Return draft
 * cannot offer the rest, so the read stops and says so
 * ({@link ReturnEligibleItemsResult.isTruncated}) instead of silently hiding
 * rows. Same bound as the custody row scan (`MAX_CUSTODY_ROW_SCAN_PAGES`) and
 * the asset custody timeline (`MAX_ASSET_CUSTODY_TIMELINE_PAGES`).
 */
export const MAX_RETURN_ELIGIBLE_PAGES = 10

/**
 * The most returnable subjects one read holds: the page cap at the wire
 * maximum. Enforced explicitly as well, so a server that over-serves a page
 * cannot push the merged list past the documented bound.
 */
export const MAX_RETURN_ELIGIBLE_ITEMS = MAX_RETURN_ELIGIBLE_PAGES * MAX_WIRE_PAGE_SIZE

/**
 * One Issue's returnable subjects, merged across every page the bounded walk
 * read. `isTruncated` is the honesty flag: true means the list is NOT the whole
 * Issue, so the UI must say so rather than present it as complete.
 */
export interface ReturnEligibleItemsResult {
  /** The merged rows, in server order, one per subject. */
  readonly items: readonly ReturnEligibleItem[]
  /** Server-reported total rows, or null when the reply carried no paging. */
  readonly totalItems: number | null
  readonly totalPages: number | null
  /** True when the bounded walk stopped before the server's last page. */
  readonly isTruncated: boolean
}

/**
 * Contract-shaped Return transport (return-workflow-frontend-fixes): the
 * server-authoritative eligible-items lookup for the Return draft form. The
 * backend owns which subjects of a posted Issue are still returnable to the
 * document's warehouse; the frontend never invents an eligible row.
 */
export interface ReturnService {
  /**
   * Lists ONE page of the returnable allocations of a posted Issue document.
   * One-based paging (clamped into the backend's `[1, 100]` pageSize range);
   * errors: `OriginalIssueInvalid`, `Returns.Unauthorized`, 400 when the id is
   * missing.
   */
  listEligibleItems: (
    originalIssueDocumentId: string,
    page?: number,
    pageSize?: number,
    context?: RequestContext,
  ) => Promise<ApiPage<ReturnEligibleItem>>
  /**
   * Every returnable allocation of a posted Issue, not just the first page:
   * walks one-based pages at the wire maximum up to
   * {@link MAX_RETURN_ELIGIBLE_PAGES} (and
   * {@link MAX_RETURN_ELIGIBLE_ITEMS} rows), merges them in server order
   * without duplicate subjects, and reports truncation instead of silently
   * dropping rows. Any page failure rejects the whole read, so a partial walk
   * is never returned as a complete list.
   */
  listAllEligibleItems: (
    originalIssueDocumentId: string,
    context?: RequestContext,
  ) => Promise<ReturnEligibleItemsResult>
}

/** One eligible-items wire read; the one-based page is clamped by the shared helper. */
function requestEligibleItemsPage(
  transport: ApiTransport,
  originalIssueDocumentId: string,
  page: number,
  pageSize: number,
  context?: RequestContext,
): Promise<ApiPage<ReturnEligibleItem>> {
  return transport.requestPage<ReturnEligibleItem>({
    path: RETURN_ELIGIBLE_ITEMS_PATH,
    method: 'GET',
    query: {
      originalIssueDocumentId,
      ...toWireOneBasedPaginationParams({ page, pageSize }),
    },
    ...withSignal(context),
  })
}

export function createReturnService(transport: ApiTransport): ReturnService {
  return {
    async listEligibleItems(originalIssueDocumentId, page = 1, pageSize = 100, context) {
      return requestEligibleItemsPage(transport, originalIssueDocumentId, page, pageSize, context)
    },

    async listAllEligibleItems(originalIssueDocumentId, context) {
      const items: ReturnEligibleItem[] = []
      // Identity is the subject, not the array position: a server that repeats
      // a row across pages must not duplicate it in the Return picker.
      const seenSubjects = new Set<string>()
      let totalItems: number | null = null
      let totalPages: number | null = null
      let pagesRead = 0
      let reachedEnd = false

      for (let pageNumber = 1; pageNumber <= MAX_RETURN_ELIGIBLE_PAGES; pageNumber += 1) {
        // The caller's signal rides on EVERY page, so a superseded read stops
        // at the next request instead of walking the rest of the Issue.
        const page = await requestEligibleItemsPage(
          transport,
          originalIssueDocumentId,
          pageNumber,
          MAX_WIRE_PAGE_SIZE,
          context,
        )
        pagesRead = pageNumber
        totalItems = page.totalItems
        totalPages = page.totalPages

        let added = 0
        for (const item of page.items) {
          const subjectKey = `${item.subjectType}:${item.subjectId}`
          if (seenSubjects.has(subjectKey)) continue
          seenSubjects.add(subjectKey)
          items.push(item)
          added += 1
        }

        if (page.items.length === 0) {
          // An empty page is the server saying nothing follows it, whatever
          // its totals claim.
          reachedEnd = true
          break
        }
        if (added === 0) {
          // A page of rows already served: walking on would only repeat them.
          // Stop rather than trust totals that contradict the rows.
          break
        }
        if (items.length >= MAX_RETURN_ELIGIBLE_ITEMS) {
          break
        }
        if (totalPages === null && totalItems === null) {
          // No paging projection: one page is all the reply can vouch for.
          reachedEnd = true
          break
        }

        // The server's own page size is the only reliable "last page" signal:
        // a short page cannot have a successor.
        const serverPageSize = page.pageSize > 0 ? page.pageSize : MAX_WIRE_PAGE_SIZE
        if (page.items.length < serverPageSize) {
          reachedEnd = true
          break
        }

        const moreByPages = totalPages !== null && pageNumber < totalPages
        const moreByItems = totalItems !== null && items.length < totalItems
        if (!moreByPages && !moreByItems) {
          reachedEnd = true
          break
        }
      }

      // A cap that bit, a repeated page, or totals that outlived the rows all
      // mean the list is incomplete: report it instead of returning it as whole.
      const overflowed = items.length > MAX_RETURN_ELIGIBLE_ITEMS
      const isTruncated =
        overflowed ||
        (totalItems !== null && items.length < totalItems) ||
        (!reachedEnd && totalPages !== null && pagesRead < totalPages)

      return {
        items: overflowed ? items.slice(0, MAX_RETURN_ELIGIBLE_ITEMS) : items,
        totalItems,
        totalPages,
        isTruncated,
      }
    },
  }
}

export const returnService = createReturnService(apiTransport)
