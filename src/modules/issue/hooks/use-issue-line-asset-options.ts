import { useCallback, useMemo, useState } from 'react'

import { useAssetsQuery } from '@/modules/asset/hooks/use-asset-queries'
import type { Asset } from '@/modules/asset/types/asset.types'
import { useDebounce } from '@/shared/hooks/use-debounce'

/**
 * Page size for the issued-asset picker. A material can hold far more InStock
 * assets than the backend's default page (20), so the picker asks for a fixed
 * chunk and pages through the rest instead of silently truncating the choice
 * at the first server page.
 */
export const ISSUE_LINE_ASSET_PAGE_SIZE = 20

/**
 * Existing-asset options source for the t05 issued-asset selector (D-IAR-01).
 *
 * One scoped query: `/assets?status=InStock` filtered by the line's material
 * and the document's source warehouse, with server-backed `search` and
 * one-based `page` state owned here. Kept in the issue module — the shared
 * editor stays transport-agnostic through its `assetSlotForLine` seam.
 */
export interface UseIssueLineAssetOptionsResult {
  /** InStock assets for this line's material at the warehouse (current page). */
  assets: readonly Asset[]
  isLoading: boolean
  /**
   * The read FAILED and holds no cached rows, so `assets` says NOTHING about
   * what the warehouse holds: it is empty because the server never answered,
   * not because there is no asset to issue. A failed read must stay
   * distinguishable from an empty one, so the caller gets its own Arabic
   * surface and a retry instead of a silently empty picker.
   */
  isError: boolean
  /** Re-runs the failed read. */
  retry: () => void
  /** True while any read is in flight, including a page/search change served from placeholder data. */
  isFetching: boolean
  /** Current search text (immediate); the query uses the debounced value. */
  search: string
  /** Updates the search text and resets to page 1 (the hit set changed). */
  setSearch: (value: string) => void
  /** Current ONE-based page owned by this hook. */
  page: number
  /** Server-reported total pages, or null when the envelope carried none. */
  pageCount: number | null
  hasPreviousPage: boolean
  hasNextPage: boolean
  /** Moves to a ONE-based page (clamped at 1, and at the server page count when known). */
  goToPage: (page: number) => void
}

/**
 * Picker UI state stamped with the warehouse/material it was written for. A
 * different line is a DIFFERENT hit set, so its effective page/search must be
 * the defaults until a setter adopts the new scope — deriving them avoids a
 * setState-in-effect reset (and the stale page it would briefly query).
 */
interface LineAssetPickerState {
  warehouseId: string | undefined
  materialId: string | undefined
  page: number
  search: string
}

export function useIssueLineAssetOptions(
  warehouseId: string | undefined,
  materialId: string | undefined,
): UseIssueLineAssetOptionsResult {
  const enabled =
    warehouseId !== undefined && warehouseId !== '' && materialId !== undefined && materialId !== ''

  const [pickerState, setPickerState] = useState<LineAssetPickerState>({
    warehouseId,
    materialId,
    page: 1,
    search: '',
  })

  const isCurrentScope =
    pickerState.warehouseId === warehouseId && pickerState.materialId === materialId
  const search = isCurrentScope ? pickerState.search : ''
  const page = isCurrentScope ? pickerState.page : 1

  const debouncedSearch = useDebounce(search)

  const setSearch = useCallback(
    (value: string) => {
      // Writing also adopts the current scope: the derived values above keep
      // the new line at the defaults until one of these setters runs. The hit
      // set changed, so restart from page 1 or the new search silently 404s
      // on a page the smaller result does not have.
      setPickerState({ warehouseId, materialId, page: 1, search: value })
    },
    [warehouseId, materialId],
  )

  const trimmedSearch = debouncedSearch.trim()

  const query = useAssetsQuery({
    warehouseId: warehouseId ?? '',
    materialId: materialId ?? '',
    status: 'InStock',
    // An empty search must not be sent as `search=` — the server binds the
    // parameter, and an empty value is a DIFFERENT filter than its absence.
    ...(trimmedSearch === '' ? {} : { search: trimmedSearch }),
    // Disabled state keeps the baseline guard: a single-row page, never a
    // real list read, until both warehouse and material are chosen.
    ...(enabled ? { page, pageSize: ISSUE_LINE_ASSET_PAGE_SIZE } : { page: 1, pageSize: 1 }),
  })

  const { refetch } = query
  const retry = useCallback(() => {
    void refetch()
  }, [refetch])

  const data = query.data
  const pageCount = data?.totalPages ?? null

  const goToPage = useCallback(
    (next: number) => {
      const target = Math.max(1, Math.trunc(next))
      // While a page change is in flight the server page count still describes
      // the previous answer; it is still the best bound we have, and it stops
      // a second التالي click from requesting a page past the end (the
      // backend answers that with an empty 200, not an error).
      setPickerState((previous) => ({
        warehouseId,
        materialId,
        page: pageCount === null ? target : Math.min(target, pageCount),
        // Adopt the current scope without carrying a previous line's search
        // into it. The functional form keeps `goToPage` stable across searches.
        search:
          previous.warehouseId === warehouseId && previous.materialId === materialId
            ? previous.search
            : '',
      }))
    },
    [warehouseId, materialId, pageCount],
  )

  return useMemo(
    () => ({
      assets: data?.items ?? [],
      isLoading: query.isLoading,
      isFetching: query.isFetching,
      // A background refetch that fails over cached rows keeps serving them
      // (the server's last answer is still the server's answer), so the
      // failure is reported only when NOTHING is known.
      isError: query.isError && data === undefined,
      retry,
      search,
      setSearch,
      page,
      pageCount,
      hasPreviousPage: data?.hasPreviousPage ?? false,
      hasNextPage: data?.hasNextPage ?? false,
      goToPage,
    }),
    [
      data,
      query.isError,
      query.isFetching,
      query.isLoading,
      retry,
      search,
      setSearch,
      page,
      pageCount,
      goToPage,
    ],
  )
}
