import type { CounterpartType } from '@/modules/organization/types/counterpart-lookup.types'
import { formatUuid } from '@/shared/utils/format'

/**
 * Arabic labels of the holder kinds (the issue recipient wording). This map
 * used to live as a private const in `transfer-custody-dialog.tsx`; it moved
 * here so the dialog and every read surface share ONE spelling of each type
 * instead of restating (or, worse, skipping) the translation per page.
 */
export const HOLDER_TYPE_LABELS_AR: Readonly<Record<CounterpartType, string>> = {
  Employee: 'موظف',
  OrganizationalUnit: 'وحدة تنظيمية',
  Site: 'موقع',
  External: 'جهة خارجية',
}

/** Arabic fallback for a holder type the map has never heard of. */
export const UNKNOWN_HOLDER_TYPE_LABEL_AR = 'جهة حائزة'

export interface CustodyHolderInput {
  readonly holderType?: string | null
  readonly holderId?: string | null
  readonly holderDisplayName?: string | null
}

export interface CustodyHolderDisplay {
  /** Primary Arabic text: the resolved holder name, else the Arabic type. */
  readonly label: string
  /**
   * Secondary Arabic/short text: the holder type when a name is shown, else
   * the shortened identifier. NEVER the full identifier and NEVER the raw
   * English type — the full value belongs only in `title`.
   */
  readonly secondary?: string
  /** The full holder identifier, for the `title` tooltip only. */
  readonly title?: string
}

/** The Arabic holder-type label, or the Arabic fallback for an unknown type. */
export function custodyHolderTypeLabelAr(holderType: string | null | undefined): string {
  if (holderType === null || holderType === undefined || holderType.trim() === '') {
    return UNKNOWN_HOLDER_TYPE_LABEL_AR
  }
  return HOLDER_TYPE_LABELS_AR[holderType as CounterpartType] ?? UNKNOWN_HOLDER_TYPE_LABEL_AR
}

/**
 * The display name the payload carries, or null when it carries none. The
 * live custody list serves the literal string `Unknown` when the counterpart
 * cannot be resolved (see `custody.types.ts`), which is a server sentinel,
 * not a name an operator should read.
 */
function resolvedHolderName(holderDisplayName: string | null | undefined): string | null {
  if (holderDisplayName === null || holderDisplayName === undefined) return null
  const trimmed = holderDisplayName.trim()
  if (trimmed === '' || trimmed.toLowerCase() === 'unknown') return null
  return trimmed
}

/**
 * The ONE holder presentation for every custody surface: Arabic type name,
 * plus the resolved person/unit name when the payload carries one, else a
 * shortened identifier with the full value confined to `title`.
 *
 * Never yields `Employee:…` / `OrgUnit:…` or a bare 36-character GUID.
 * A missing holder yields `{ label: '—' }`.
 */
export function formatCustodyHolder(
  holder: CustodyHolderInput | null | undefined,
): CustodyHolderDisplay {
  if (holder === null || holder === undefined) {
    return { label: '—' }
  }

  const typeLabel = custodyHolderTypeLabelAr(holder.holderType)
  const holderId =
    holder.holderId === null || holder.holderId === undefined || holder.holderId.trim() === ''
      ? null
      : holder.holderId.trim()
  const name = resolvedHolderName(holder.holderDisplayName)

  if (name !== null) {
    return holderId === null
      ? { label: name, secondary: typeLabel }
      : { label: name, secondary: typeLabel, title: holderId }
  }

  if (holderId !== null) {
    return { label: typeLabel, secondary: formatUuid(holderId), title: holderId }
  }

  if (holder.holderType !== null && holder.holderType !== undefined && holder.holderType !== '') {
    return { label: typeLabel }
  }

  return { label: '—' }
}
