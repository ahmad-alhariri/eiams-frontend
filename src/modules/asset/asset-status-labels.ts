import type { AssetCurrentStatus } from '@/modules/asset/types/asset.types'

/**
 * Arabic labels for the LIVE asset statuses (list filter + badges).
 *
 * The live API serves six states (`Domain.Common.AssetCurrentStatus`):
 * `InStock`, `Issued`, `InCustody`, `Disposed`, `Unknown` and `Cancelled`.
 * `Unknown` is the server's fallback for an unclassified state, so it is
 * labelled like any other state instead of being left to a generic
 * fallback. Cancelled is visible in the authorized registry/history only;
 * reports and active selectors exclude it.
 */
export const ASSET_STATUS_LABELS_AR = {
  InStock: 'في المخزن',
  Issued: 'مصروف',
  InCustody: 'قيد العهدة',
  Disposed: 'مستبعد',
  Unknown: 'غير معروف',
  Cancelled: 'ملغى التسجيل',
} as const satisfies Record<AssetCurrentStatus, string>

export const ASSET_STATUSES = Object.keys(ASSET_STATUS_LABELS_AR) as AssetCurrentStatus[]

/** The reportable active states; excludes both the fallback and cancelled registrations. */
type SettledAssetStatus = Exclude<AssetCurrentStatus, 'Unknown' | 'Cancelled'>

/**
 * The reports module still imports the snapshot-era names for the same
 * labels; they stay as aliases of this module's map so that consumer keeps
 * compiling while it is migrated onto the live vocabulary.
 */
export const ASSET_DERIVED_STATUS_LABELS_AR: Readonly<Record<SettledAssetStatus, string>> =
  ASSET_STATUS_LABELS_AR

export const ASSET_DERIVED_STATUSES: readonly SettledAssetStatus[] = ASSET_STATUSES.filter(
  (status): status is SettledAssetStatus => status !== 'Unknown' && status !== 'Cancelled',
)
