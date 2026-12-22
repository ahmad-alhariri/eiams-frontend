/**
 * Catalog WIRE TYPES the shared layer needs, moved verbatim from
 * `modules/catalog/types/catalog.api-types.ts` so `modules -> shared` stays the only
 * dependency direction (shared code types against these, never against the
 * module). D-INT-02 ownership is unchanged: this file mirrors the backend DTOs
 * documented in the catalog module's api-types; the module re-exports them, so
 * every existing module import keeps compiling.
 */

import type { RecordStatus, Uuid } from '@/shared/types/wire-primitives'
import type { ApiPage } from '@/shared/api/api-contracts'
export type { NamedReference } from '@/shared/types/wire-primitives'

/**
 * Material status as the backend SERVES it — a superset of {@link RecordStatus}
 * with the terminal `Archived` state (backend `Domain.Materials.MaterialStatus`
 * doc-comment says exactly that, and that is why it is its own enum rather than
 * the shared one).
 *
 * Applies to Material reads AND to the `status` query filter on
 * `GET /catalog/materials` (the controller binds `MaterialStatus? status`).
 */
export type MaterialStatus = 'Active' | 'Inactive' | 'Archived'

/**
 * Backend `Domain.Materials.MaterialKind` — `Consumable, Durable, Asset`.
 *
 * `Durable` MUST exist even though the frontend labels may lag: the backend
 * serves it (`MATERIAL_KIND_LABELS` in `catalog-labels.ts` is a
 * `Record<MaterialKind, string>`, so a missing key there is a compile error,
 * not a runtime blank — the lagging label is the call site's problem, not this
 * contract's). A union without `Durable` makes every durable material read
 * back as an impossible value.
 */
export type MaterialKind = 'Consumable' | 'Durable' | 'Asset'

/**
 * Backend `Domain.Materials.TrackingType` — `Quantity, Serial`.
 *
 * Previously missing from the frontend contract entirely: the create/update
 * bodies bind it as `[JsonRequired]`, so a material form that cannot express
 * it cannot save.
 */
export type TrackingType = 'Quantity' | 'Serial'

/**
 * Material's version field is `catalogVersion`, NOT `rowVersion`. The only
 * other versioned record in this module is {@link MaterialUnitConversion},
 * whose token is `rowVersion` on a different route; the two are independent
 * and neither is interchangeable with the other.
 *
 * Materials bind `expectedCatalogVersion` (required, `> 0`) on UPDATE and on
 * the status command. The frontend used to send `rowVersion`, which no
 * material record carries, and every material update failed with 400
 * `REQUEST_VALIDATION_FAILED` — a live production bug this contract retires.
 * `catalogVersion` starts at 1 and increments ONLY when `materialKind` or
 * `trackingType` change; descriptive edits leave it alone. A stale echo is
 * refused with 409 `MATERIALS_CATALOG_VERSION_MISMATCH`
 * (`details = { material_id, expected_catalog_version,
 * current_catalog_version }`). Related 409s the UI must expect:
 * `MATERIALS_CLASSIFICATION_LOCKED` (kind/tracking changed after operational
 * use) and `MATERIALS_ARCHIVED_IS_TERMINAL` (Archived is terminal).
 *
 * Do NOT add `expectedRowVersion` / `rowVersion` to domain / category /
 * family / unit: the columns do not exist and the records do not bind them. A
 * single "upsert" shape carrying `rowVersion` everywhere is what broke every
 * material save.
 *
 * `requiresAssetNumber` is SERVER-DERIVED (`MaterialResponse` comment +
 * create record omits it): readable, never sendable.
 *
 * `attributes` is a JSON OBJECT STRING or `null` — the backend stores it as
 * text and an array or primitive is a validation failure, so a form must
 * `JSON.stringify` a record, not hand over a stringified list.
 *
 * `materialDomainId`/`materialDomainName` are DERIVED via
 * FamilyId → Category → MaterialDomain (there is no direct FK), and
 * `baseUnitId`/`baseUnitSymbol` are the material's own base unit. Both pairs
 * are read-only here: `familyId` and `baseUnitId` are create-only and are
 * deliberately absent from {@link UpdateMaterialRequest}.
 */
export interface Material {
  readonly id: Uuid
  readonly familyId: Uuid
  readonly nameAr: string
  readonly nameEn: string | null
  readonly code: string
  readonly materialKind: MaterialKind
  readonly trackingType: TrackingType
  readonly hasExpiry: boolean
  readonly requiresAssetNumber: boolean
  readonly catalogVersion: number
  readonly attributes: string | null
  readonly status: MaterialStatus
  readonly materialDomainId: Uuid
  readonly materialDomainName: string
  readonly baseUnitId: Uuid
  readonly baseUnitSymbol: string
}

/**
 * `{ id, materialId, fromUnitId, toBaseUnitId, factor, rowVersion }`.
 *
 * The projection here deliberately omits `status`: no screen in this app
 * consumes it, and a conversion's lifecycle in the UI is DELETE, not a status
 * change. That is also why {@link MaterialUnitConversionPage} has no status
 * filter and why the service exposes `removeMaterialUnitConversion` and NO
 * `setMaterialUnitConversionStatus`.
 *
 * `factor` is a JSON **NUMBER** on the wire (`"factor":12.000000`), even
 * though the column is `DECIMAL(18,6)`. The shared `api-contracts.ts` design
 * note about `PositiveDecimal18_6` string transport describes the DOCUMENT
 * decimals; this field was verified live as a number, and the frozen
 * generated snapshot's `factor: string` is the fiction. Keep `number` — a
 * string here would fail JSON binding against the `decimal Factor` the
 * controllers declare.
 *
 * `rowVersion` is the conversion's concurrency token, served by this read and
 * required back as `expectedRowVersion` on UPDATE (body) and DELETE (query).
 * It is NOT Material's `catalogVersion`: the two aggregates version
 * independently, and a conversion's token must never be taken from the
 * material.
 */
export interface MaterialUnitConversion {
  readonly id: Uuid
  readonly materialId: Uuid
  readonly fromUnitId: Uuid
  readonly toBaseUnitId: Uuid
  readonly factor: number
  readonly rowVersion: number
}

/**
 * `{ items, page, pageSize, totalItems, totalPages, hasPreviousPage,
 * hasNextPage, totalCount }` — the normalized page every catalog list reads.
 * See `ApiPage<T>` in `shared/api/api-contracts.ts`.
 */
export type MaterialUnitConversionPage = ApiPage<MaterialUnitConversion>

/**
 * `GET /catalog/materials/{materialId}/unit-conversions` binds NO filter —
 * the material comes from the path and nothing else but pagination applies.
 */
export interface ListMaterialUnitConversionsQuery {
  readonly page?: number
  readonly pageSize?: number
}

/**
 * `UnitOfMeasure` — the catalog's unit-of-measure projection. `unitType` is a
 * free-form string on the wire (backend `string`, max 50), so it is deliberately
 * NOT narrowed to a union.
 */
export interface UnitOfMeasure {
  readonly id: Uuid
  readonly name: string
  readonly symbol: string
  readonly unitType: string
  readonly status: RecordStatus
}

/** Every unit-of-measure list result IS the shared `ApiPage<UnitOfMeasure>`. */
export type UnitOfMeasurePage = ApiPage<UnitOfMeasure>

/** `GET /catalog/units-of-measure` binds NO filter at all — not even `status`. */
export interface ListUnitsOfMeasureQuery {
  readonly page?: number
  readonly pageSize?: number
}

/** `{ id, name, code, status }` — canonical owner; re-exported by catalog module. */
export interface MaterialDomain {
  readonly id: Uuid
  readonly name: string
  readonly code: string
  readonly status: RecordStatus
}

/**
 * `GET /catalog/materials` filters: `search?`, `familyId?`,
 * `materialDomainId?`, `status?` — the material domain filter is
 * `materialDomainId`, not `domainId`/`categoryId`, and `search` matches the
 * material name/code server-side. `status` is {@link MaterialStatus}, so
 * `Archived` is expressible here.
 */
export interface ListMaterialsQuery {
  readonly page?: number
  readonly pageSize?: number
  readonly search?: string
  readonly familyId?: Uuid
  readonly materialDomainId?: Uuid
  readonly status?: MaterialStatus
}
