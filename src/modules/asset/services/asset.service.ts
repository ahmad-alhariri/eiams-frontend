import type { ApiPage } from '@/shared/api/api-contracts'
import type { ApiTransport, RequestContext } from '@/shared/api/api-transport'
import { withSignal } from '@/shared/api/api-transport'
import { MAX_WIRE_PAGE_SIZE, toWireOneBasedPaginationParams } from '@/shared/api/pagination'
import { apiTransport } from '@/shared/api/transport'

import type {
  Asset,
  AssetCurrentStatusInfo,
  AssetCustodyTimelineRow,
  AssetDetails,
  AssetMovement,
  ListAssetMovementsQuery,
  ListAssetsQuery,
} from '@/modules/asset/types/asset.types'
import { pathWithId } from '@/shared/services/api-path'

const ASSETS_PATH = '/assets'
const ASSET_PATH = '/assets/{assetId}'
const ASSET_CURRENT_STATUS_PATH = '/assets/{assetId}/current-status'
const ASSET_CUSTODY_TIMELINE_PATH = '/assets/{assetId}/custody-timeline'
const ASSET_MOVEMENTS_PATH = '/assets/{assetId}/movements'

/**
 * The most custody-timeline pages one read walks. At the wire maximum that
 * is a thousand rows of one asset's append-only ledger — bounded like the
 * custody row scan, and the caller is told via
 * {@link AssetCustodyTimelineResult.isTruncated} when the cap bit.
 */
export const MAX_ASSET_CUSTODY_TIMELINE_PAGES = 10

/** One asset's custody timeline plus the paging facts the ledger page needs. */
export interface AssetCustodyTimelineResult {
  readonly items: readonly AssetCustodyTimelineRow[]
  /** Server-reported total rows, or null when the reply carried no paging. */
  readonly totalItems: number | null
  readonly totalPages: number | null
  /** True when the page cap stopped the read before the last page. */
  readonly isTruncated: boolean
}

/**
 * Sends a list query through the ONE shared pagination clamp.
 *
 * `page` is ONE-based on both sides (`useServerPagination` and the wire
 * `PaginationQueryParameters.Page` is `Range(1, 21474836)`), so the helper
 * only clamps it. The previous `pageIndex` was forwarded verbatim, which put
 * `pageIndex=0` on the wire — a parameter the server does not bind, so every
 * list stayed on its first page.
 */
function withWirePagination<TQuery extends { readonly page?: number; readonly pageSize?: number }>(
  query: TQuery,
): Record<string, string | number | boolean | undefined> {
  const { page, pageSize, ...filters } = query
  return {
    ...toWireOneBasedPaginationParams({ page, pageSize }),
    ...(filters as Record<string, string | number | boolean | undefined>),
  }
}

export interface AssetService {
  listAssets: (query: ListAssetsQuery, context?: RequestContext) => Promise<ApiPage<Asset>>
  getAsset: (assetId: string, context?: RequestContext) => Promise<AssetDetails>
  /**
   * The DERIVED status projection (`v_asset_current_status`) of one asset:
   * where the asset stands right now, who holds it, and its last movement.
   */
  getAssetCurrentStatus: (
    assetId: string,
    context?: RequestContext,
  ) => Promise<AssetCurrentStatusInfo>
  /**
   * Custody timeline for one asset (active + historical rows), served by
   * `GET /api/v1/assets/{assetId}/custody-timeline` as a paged envelope.
   * Pages are walked at the server's maximum page size up to
   * {@link MAX_ASSET_CUSTODY_TIMELINE_PAGES}; `isTruncated` says whether the
   * cap stopped the read, so no caller claims completeness it did not fetch.
   */
  getAssetCustodyTimeline: (
    assetId: string,
    context?: RequestContext,
  ) => Promise<AssetCustodyTimelineResult>
  listAssetMovements: (
    assetId: string,
    query: ListAssetMovementsQuery,
    context?: RequestContext,
  ) => Promise<ApiPage<AssetMovement>>
}

/**
 * Contract-only asset reads.
 *
 * Every payload here is the LIVE flat row (see `types/asset.types.ts`); the
 * server owns the derived status, the custody state and the movement
 * provenance, and the client never infers an asset's lifecycle from other
 * records.
 */
export function createAssetService(transport: ApiTransport): AssetService {
  return {
    async listAssets(query, context) {
      return transport.requestPage<Asset>({
        path: ASSETS_PATH,
        method: 'GET',
        query: withWirePagination(query),
        ...withSignal(context),
      })
    },
    async getAsset(assetId, context) {
      return transport.request<AssetDetails>({
        path: pathWithId(ASSET_PATH, '{assetId}', assetId),
        method: 'GET',
        ...withSignal(context),
      })
    },
    async getAssetCurrentStatus(assetId, context) {
      return transport.request<AssetCurrentStatusInfo>({
        path: pathWithId(ASSET_CURRENT_STATUS_PATH, '{assetId}', assetId),
        method: 'GET',
        ...withSignal(context),
      })
    },
    async getAssetCustodyTimeline(assetId, context) {
      const items: AssetCustodyTimelineRow[] = []
      let totalItems: number | null = null
      let totalPages: number | null = null
      let isTruncated = false

      for (let pageNumber = 1; pageNumber <= MAX_ASSET_CUSTODY_TIMELINE_PAGES; pageNumber += 1) {
        const page = await transport.requestPage<AssetCustodyTimelineRow>({
          path: pathWithId(ASSET_CUSTODY_TIMELINE_PATH, '{assetId}', assetId),
          method: 'GET',
          query: toWireOneBasedPaginationParams({
            page: pageNumber,
            pageSize: MAX_WIRE_PAGE_SIZE,
          }),
          ...withSignal(context),
        })
        items.push(...page.items)
        totalItems = page.totalItems
        totalPages = page.totalPages

        if (page.items.length === 0) break
        // No paging projection: one page is all the reply can vouch for.
        if (totalPages === null) break
        if (pageNumber >= totalPages) break
        if (pageNumber === MAX_ASSET_CUSTODY_TIMELINE_PAGES) {
          isTruncated = true
        }
      }

      return { items, totalItems, totalPages, isTruncated }
    },
    async listAssetMovements(assetId, query, context) {
      return transport.requestPage<AssetMovement>({
        path: pathWithId(ASSET_MOVEMENTS_PATH, '{assetId}', assetId),
        method: 'GET',
        query: withWirePagination(query),
        ...withSignal(context),
      })
    },
  }
}

export const assetService = createAssetService(apiTransport)
