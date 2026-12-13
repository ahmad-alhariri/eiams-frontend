import { useQuery } from '@tanstack/react-query'

import { organizationService } from '@/modules/organization/services/organization.service'
import { MASTER_DATA_STALE_TIME } from '@/shared/services/query.client'
import { queryKeys, RESOURCES } from '@/shared/services/query-keys'

/**
 * Cache key for the single tenant-wide display brand. It is PUBLIC (not scoped)
 * because the brand is one tenant-wide record, not a property of the active
 * scope. The query itself is now genuinely public too: it reads the anonymous
 * `GET /organization-brand` projection, never the protected `GET /organizations`.
 */
export const activeOrganizationQueryKey = queryKeys.public(RESOURCES.organization, 'active')

/**
 * Minimal central source for the display brand (ADR-0004 / D-ORG-01-prep:
 * "derive display brand from the org record, never hardcode" — canonical name
 * confirmed by RESOLUTION-076). v1 seeds exactly ONE organization; the backend
 * projection exposes that record's name only, with no id/code/status fields.
 *
 * The query is intentionally UNGATED: on `/login` nobody is authenticated, so a
 * session gate (or `GET /organizations`, which answers 401 → `/auth/refresh`)
 * left the brand empty — the divergence recorded in login diagram card #7. The
 * public endpoint makes the brand available on the anonymous surface without
 * weakening the protected organization directory and without a fallback name.
 *
 * There is NO hardcoded brand fallback: when the record is unavailable the
 * caller renders no organization name rather than a literal, so a second tenant
 * can never inherit the first one's branding.
 */
export function useActiveOrganization() {
  return useQuery({
    queryKey: activeOrganizationQueryKey,
    queryFn: ({ signal }) => organizationService.getOrganizationBrand({ signal }),
    staleTime: MASTER_DATA_STALE_TIME,
    retry: false,
  })
}
