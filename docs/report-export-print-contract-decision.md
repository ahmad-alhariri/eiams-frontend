# EIAMS v1 Report Export and Print Contract Decision

> **Status:** Ratified
> **Decision ID:** D-RPT-03
> **Ratifies:** `eiams-frontend-opv2` — blocks `e23-t10`
> **Reviewed by:** Product + Backend/API owner
> **Date:** 2026-09-25

---

## Summary

This decision ratifies the EIAMS v1 report export and print contract. It defines which reports support export and print, the endpoint contract for server-generated exports, the printable layout requirements, explicit rejections of client-side reconstruction, and the interim informal print behavior.

This decision is scoped to v1. Advanced export features (scheduled delivery, Excel with formulas, report subscriptions) are deferred to v2.

---

## Amendment — 2026-12-18 (FQ19-EXPORT-DOC-RECONCILE): D-EXP-01 reconciliation

> **Status of §§1–9 below:** preserved verbatim as the 2026-09-25 D-RPT-03 record. Where they conflict with this amendment, **this amendment governs**. Controlling authority is canonical **D-EXP-01** (`docs/DECISIONS.md:4`, 2026-10-27), ratifying **RESOLUTION-069** (`docs/integration/decision-summary.md:93`): report export is a **synchronous CSV download** (UTF-8 BOM, CRLF, 10,000-row cap, CSV-injection hardening) over five surfaces including movements as an independent export — **no PDF, no XLSX, no background export job** in v1. Verified 2026-12-18 against the actual report queries/filters and CSV code cited below; this amendment changes no code, API, permission, or route.

### Historical — superseded, do not implement from §§1–9

- **PDF (all of it):** §1 `PDF` export formats and "Official Print ✅", §3.4 PDF content type, §4 server-side PDF layout, §7 `ExportFormat = pdf | csv`, and §8 PDF fixtures are **historical**. There is no PDF export endpoint; the former "Asset & Custody: CSV excluded" rationale is also gone (assets export as CSV below). PDF remains rejected for v1 (cf. `docs/DECISIONS.md:10` Rejected list).
- **202 / async job:** §3.1 `format = pdf | csv`, §3.2 `202` + `{ jobId, status: "processing" }`, §3.3 polling (`GET /reports/exports/{jobId}`, download URL, 24h expiry), §7 async paths/schemas, and §8 "handling 200 and 202 responses, polling" are **historical**. No `ExportJob`/`jobId`/`/reports/exports/` exists in backend `src`; every export answers synchronously (200 file or an ordinary API error). RESOLUTION-069 directed deletion of the unused export-job client path, and the frontend export service is a direct synchronous Blob download (`eiams-frontend/src/modules/reports/services/reports-export.service.ts:15-18,143-147`).
- **Universal `siteId`:** §2.1 "`siteId` and `warehouseId` are forwarded … omitted = all in scope" and the §3.1 `siteId` parameter row are **historical**. No current export (or report read) query binds `siteId` — `siteId` does not appear in `eiams-backend/src/Application/Reports/**` or the export controllers. Scope is **server-derived** from the caller's permission scope (`GetWarehousePermissionScopeAsync` → `HasEnterpriseAccess` / `WarehouseIds`, intersected with the optional `warehouseId` filter; e.g. `ExportReportCsvQueryHandlers.cs:37-42`, `GetInventoryReportQueryHandler.cs:50-51`). A client-supplied `siteId` is not a contract parameter.
- **§2.2 domain-gate table:** remains superseded by the 2026-12-16 (FQ19) addendum in §2.2. That addendum's closing claim that "§1/§3 remains in force" is itself superseded by this amendment insofar as §1/§3 prescribe PDF, 202, or `siteId`. The actual gates preserved below govern.
- **§2.3 audit list:** the per-export server audit entry (including download URL) is not evidenced in the current CSV controllers/handlers inspected for this amendment and is not relied on by the current contract; treat as historical wording pending a separate audit reconciliation.
- **§3.1 parameter names/defaults** (`dateFrom`/`dateTo` defaulting to current month): superseded by the per-endpoint filter names in the table below (`fromUtc`/`toUtc`, etc.).

### Current contract in force (verified 2026-12-18)

Synchronous CSV only. `format`, when sent, must be `csv`; anything else → `400 Reports.ExportFormatInvalid` (e.g. `ExportInventoryReportCsvController.cs:35-38`; `CsvExportHttpResult.cs:12-20`). Each endpoint exports the **entire filtered result** — optional `page`/`pageSize` are ignored. Success is `200` `text/csv; charset=utf-8` (`CsvExportHttpResult.cs:41`) with the BOM carried in the file bytes, CRLF line endings, quoted cells, and formula-injection neutralisation (`'` prefix for cells starting `= + - @` after leading whitespace) (`CsvDocumentBuilder.cs:8,48,59-61`). More than 10,000 matching rows → `422 Reports.ExportRowLimitExceeded` (`CsvExportHttpResult.cs:24-32`; cap at `ExportReportCsvQueryHandlers.cs:234`); success responses carry `X-Export-Row-Limit`/`X-Export-Total-Rows` (`CsvExportHttpResult.cs:37-39`). There is no `202` and no download-URL handoff.

| Surface (D-EXP-01 five) | Endpoint | Permission (controller + handler re-check) | Optional filters besides `format=csv` |
|---|---|---|---|
| Inventory balance | `GET /reports/inventory/export` | `report.view` | `warehouseId`, `materialId`, `search` |
| Asset & Custody | `GET /reports/assets/export` | `report.view` | `warehouseId`, `status` |
| Count Adjustment | `GET /reports/count-adjustments/export` | `report.view` | `warehouseId`, `fromUtc`, `toUtc` |
| Operational Documents | `GET /reports/documents/export` | `report.view` | `warehouseId`, `documentType`, `status`, `fromUtc`, `toUtc` |
| Stock Movement (independent, sibling of the movements list — not a new reports controller) | `GET /inventory/movements/export` | `inventory.view` | `warehouseId`, `materialId`, `documentId`, `movementType`, `fromUtc`, `toUtc`, `search`, `sortBy`, `sortDirection` |

Separate reconciliation export (actual, not counted in D-EXP-01's five): `GET /inventory/balances/mismatches/export`, gated by `inventory.balance.verify`, filters `warehouseId`, `materialId`.

### Role gates preserved

The gates above are the actual gates and are unchanged by this amendment: enforced twice in the backend — `[HasPermission(...)]` on each export controller (e.g. `ExportInventoryReportCsvController.cs:20`, `ExportStockMovementsCsvController.cs:22`, `ExportInventoryBalanceMismatchesCsvController.cs:20`) and a handler re-check (`HasPermissionAsync`, e.g. `ExportReportCsvQueryHandlers.cs:30-35,190-195`) — and mirrored in the frontend, where `ExportButton` renders nothing without `has(requiredPermission)` (`eiams-frontend/src/modules/reports/components/export-button.tsx:63-65`), with `report.view` on the four report tables and `inventory.view` on stock movements. The superseded §2.2 domain codes (`asset.view`, `document.view`, …) must not be reintroduced from §§1–9.

### Print sunset preserved

§6 stands, and its §6.3 sunset condition has triggered: formal CSV export is live, so the interim informal print bridge is retired on the report tables ("print bridge is retired now that the formal export is live" — e.g. `eiams-frontend/src/modules/reports/components/asset-report-table.tsx:157`, with the same retirement in the inventory-balance, count-adjustment, operational-documents, and stock-movement tables). `window.print()` remains informal-only and is still rejected as an official export (§5); nothing in this amendment resurrects print as a formal export. The dashboard remains visual-only with no export/print (§1 last row), unchanged.

---

## Section 1 — Report Kinds and Their Export/Print Capabilities

The following matrix defines which export formats and print modes apply to each report type.

| Report Type | Official Export? | Export Formats | Official Print? | Informal Print? | Notes |
|---|---|---|---|---|---|
| Inventory Balance | ✅ Yes | PDF, CSV | ✅ Yes | ✅ Yes | Full-result export; filter-bound print |
| Asset & Custody | ✅ Yes | PDF | ✅ Yes | ✅ Yes | Personal data sensitivity; CSV excluded |
| Count Adjustment | ✅ Yes | PDF | ✅ Yes | ✅ Yes | Official record; full-result export |
| Stock Movement | ✅ Yes | PDF, CSV | ✅ Yes | ✅ Yes | Full-result export via `GET /inventory/movements/export` (no `/reports/movements` exists per D-RPT-01); filter-bound print |
| Operational Documents | ✅ Yes | PDF | ✅ Yes | ✅ Yes | Official record; full-result export |
| Dashboard (KPI) | ❌ No | — | ❌ No | ❌ No | Visual-only; not a legal document |

**Rationale:** Dashboard is excluded because it is a real-time aggregation that has no authoritative archival form. The KPI card values and charts are meaningful only in the context of the current session. Official audit records are derived from the underlying inventory/asset/movement tables, not the dashboard projection.

---

## Section 2 — Scope, Authorization, and Audit

### 2.1 Scope Safety

Export and print are **scope-bound**. The server enforces that the caller can only export data within their active scope (site/warehouse). The client MUST send the same scope parameters that are applied to the on-screen report.

- `siteId` and `warehouseId` are forwarded from the active scope context
- If no scope is active (e.g., system-wide admin), the server applies its own scope rules
- Exporting cross-site or cross-warehouse data without authorization is rejected by the server

### 2.2 Authorization

| Report | Required Permission |
|---|---|
| Inventory Balance export/print | `inventory.view` |
| Asset & Custody export/print | `asset.view` |
| Count Adjustment export/print | `inventory.view` |
| Stock Movement export/print | `inventory.view` |
| Operational Documents export/print | `document.view` |

The UI hides export/print controls when the caller lacks the required permission.

> **Addendum — 2026-12-16 (FQ19):** The permission table in §2.2 above is superseded by this addendum — each export's required permission mirrors its source read endpoint (`report.view` for the four `/reports` reports, `inventory.view` for stock movements, `inventory.balance.verify` for reconciliation mismatches). The previous domain gates were removed because they were inconsistent with the ungated print action on the same `report.view`-gated page and conflicted with the canonical permission matrix (`docs/route-permission-scope-matrix.md`) and D-EXP-01. The surfaces/CSV contract in §1/§3 remains in force; only §2.2's permission-code table is superseded by this addendum.

### 2.3 Audit Trail

Every export operation writes an audit log entry containing:
- User ID
- Timestamp (UTC)
- Report type
- Applied scope (site, warehouse)
- Filter parameters used
- `recordCount` of exported result
- Download format
- Download URL (if applicable)

The audit entry is written by the **server**, not the client. The client cannot forge export audit records.

---

## Section 3 — Export Endpoint Contract

### 3.1 Endpoint Design

```
GET /reports/{reportType}/export
```

| Path parameter | Value | Notes |
|---|---|---|
| `reportType` | `inventory` \| `assets` \| `count-adjustments` \| `movements` \| `documents` | Matches the existing read endpoint path segment |

| Query parameter | Type | Required | Notes |
|---|---|---|---|
| `format` | `pdf` \| `csv` | Yes | Format selection |
| `dateFrom` | ISO 8601 date | No | Defaults to first day of current month |
| `dateTo` | ISO 8601 date | No | Defaults to current date |
| `warehouseId` | UUID | No | Scoped warehouse; omitted = all in scope |
| `siteId` | UUID | No | Scoped site; omitted = all in scope |

### 3.2 Response Codes

| Status | Condition | Body |
|---|---|---|
| `200` | Small report (< 5,000 rows) ready immediately | Binary PDF or CSV |
| `202` | Large report requires async processing | `{ "jobId": "uuid", "status": "processing" }` |
| `400` | Invalid format or missing required params | Problem Details JSON |
| `401` | Not authenticated | Problem Details JSON |
| `403` | Missing required permission | Problem Details JSON |

### 3.3 Async Job Polling

```
GET /reports/exports/{jobId}
```

| Status | Body |
|---|---|
| `processing` | `{ "jobId": "uuid", "status": "processing", "progress": 45 }` |
| `ready` | `{ "jobId": "uuid", "status": "ready", "downloadUrl": "/reports/exports/{jobId}/download", "expiresAt": "ISO 8601", "recordCount": 14287 }` |
| `failed` | `{ "jobId": "uuid", "status": "failed", "error": "message" }` |
| `404 Not Found` | `{ "type": "about:blank", "title": "Not Found", "status": 404, "detail": "Export job not found or expired" }` |

- Polling interval: 2 seconds
- Download URL is valid for 24 hours and requires authentication
- Download URL must not be guessable (UUID v4 or equivalent)
- File name in `Content-Disposition` header: `EIAMS_{reportType}_{dateFrom}_{dateTo}.{ext}`

### 3.4 Content Types

| Format | Content-Type |
|---|---|
| PDF | `application/pdf` |
| CSV | `text/csv; charset=utf-8-bom` |

CSV uses UTF-8 with BOM to ensure Arabic characters open correctly in Excel.

---

## Section 4 — PDF Layout Specification

The PDF is rendered **server-side**. The client never constructs the PDF. The server applies the following layout:

### 4.1 Page Structure

```
┌──────────────────────────────────────────────────────┐
│ HEADER                                                │
│ [Company Logo]  [Report Title — Arabic]               │
│ Scope: [site name] / [warehouse name]                │
│ Generated: 25 سبتمبر 2026 at 10:30 AM                │
├──────────────────────────────────────────────────────┤
│                                                        │
│ [Report content — Arabic RTL, tabular]               │
│                                                        │
│                                                        │
├──────────────────────────────────────────────────────┤
│ FOOTER                                                │
│ Page 3 of 12  |  Classification: Internal           │
│ Generated by: ahmad@eiams.com | EIAMS v1.0.0         │
└──────────────────────────────────────────────────────┘
```

### 4.2 Header Requirements

- Company name (configurable, stored on server)
- Report title in Arabic (translated from report type key)
- Scope context: site name and warehouse name (or "جميع المخزون" if no warehouse filter)
- Generation timestamp in Arabic format (Gregorian and Hijri)
- Filter summary if non-default filters are applied

### 4.3 Footer Requirements

- Page X of Y (using Arabic numerals: ١ of ١٢)
- Document classification: `Internal` / `Confidential` (per report type)
- Generator user identifier
- EIAMS version

### 4.4 Table Formatting

- All tables use Arabic RTL direction (`dir="rtl"`)
- Column headers in Arabic, bold
- Alternating row backgrounds (white / Ivory Mist `#EDEBE0`)
- Grid lines: light gray `#E8ECF0`
- Font: system serif for Arabic text, monospace for numbers
- Page breaks: avoid splitting a row across pages (keep-row-together rule)

### 4.5 Accessibility

- PDF/UA tagged PDF for screen reader compatibility
- Document title in PDF metadata
- Language declared as `ar` (Arabic)

---

## Section 5 — Explicit Rejections

The following approaches are explicitly rejected for v1:

| Rejected Approach | Reason |
|---|---|
| Browser `window.print()` as official export | No scope guarantee, no legal header, no pagination contract, browser adds uncontrolled headers/footers |
| Client-side PDF generation from TanStack Query data | No server authority, no scope enforcement, client can filter/skip rows |
| Client-side CSV generation from table data | Same scope/authority problems; also encoding issues with Arabic |
| Export of visible paginated rows only | Misrepresents a page of data as a complete report |
| Export without scope context | Violates data governance and the scoped data model |
| Dashboard print or export | Dashboard is not an authoritative document; underlying tables are the system of record |

---

## Section 6 — Interim Informal Print (v1 Bridge)

While awaiting backend implementation of the export endpoints, the frontend MAY implement an **informal print** button on each report table (not on the dashboard). This is a UX convenience only and MUST NOT be represented as an official export.

### 6.1 Behavior

- Triggers `window.print()` with a scoped `@media print` stylesheet
- The print output shows the **currently visible filtered table** (same as what the user sees on screen)
- No server audit log is written
- No pagination guarantee
- Browser controls headers and footers

### 6.2 UI Requirements

| Element | Specification |
|---|---|
| Button label | "طباعة" |
| Icon | `Printer` (Tabler Icons — per ui-design.md §11 icon table) |
| Placement | Top-right of each report table toolbar |
| Scope | Only on report tables; NOT on dashboard |
| Visual indication | Button is styled consistently with the existing toolbar actions |
| Accessibility | `aria-label="طباعة هذا التقرير"` |

### 6.3 Rejection as Official Export

This button MUST be clearly understood as an informal convenience. The documentation and any user-facing copy must clarify:
- "هذه طباعة غير رسمية — للحصول على تقرير رسمي، استخدم التصدير بعد التحديث القادم للنظام"
- The print button is hidden when a formal export feature becomes available

---

## Section 7 — OpenAPI Impact

When the backend implements the export contract, the following must be added to `eiams-v1.openapi.json`:

1. **5 new path templates** (one per exportable report type):
   - `GET /reports/inventory/export`
   - `GET /reports/assets/export`
   - `GET /reports/count-adjustments/export`
   - `GET /reports/documents/export`
   - `GET /inventory/movements/export` — Note: there is no `/reports/movements` endpoint; the stock movement export uses the existing `GET /inventory/movements` ledger path (per D-RPT-01 §3 line: "Use the existing generated inventory movement ledger read already governed by D-INV-READ-01, not an invented report endpoint")

2. **1 async job path:**
   - `GET /reports/exports/{jobId}`
   - `GET /reports/exports/{jobId}/download`

3. **New schemas:**
   - `ExportJob` — `{ jobId, status, progress?, downloadUrl?, expiresAt?, recordCount?, error? }`
   - `ExportFormat` — enum `pdf | csv`

4. **Provenance update:**
   - Add ratification entry in `contracts/openapi/eiams-v1.provenance.json`
   - Reference this document (D-RPT-03)

---

## Section 8 — Implementation Notes for e23-t10

Frontend implementation of `e23-t10` is unblocked by this decision. The following implementation sequence is recommended:

1. **Service layer:** `reports-export.service.ts` with `exportReport()` method handling 200 and 202 responses, polling for async jobs
2. **Export button component:** `src/shared/ui/export-button.tsx` — handles permission check, loading state, error state, and calls the export service
3. **MSW handlers:** Add mock `GET /reports/{type}/export` handlers returning fixture PDFs/CSVs for testing
4. **Print button (interim):** Per Section 6 above; hidden when formal export is available
5. **Provenance:** Updated to reference D-RPT-03

---

## Section 9 — v2 Deferred

The following are explicitly out of scope for v1 and should be revisited in the v2 planning cycle:

| Feature | Reason for deferral |
|---|---|
| Excel export with formulas and formatting | Requires Office Open XML spec work; Arabic Excel support complexity |
| Scheduled report delivery (email) | Notification system not yet in scope |
| Report subscriptions | Requires notification infrastructure |
| Custom report builder | Requires report schema design |
| Multi-language reports (English) | v1 is Arabic-only |
| PDF archive with digital signature | Requires PKI infrastructure |

---

## Appendix A — Glossary

| Term | Definition |
|---|---|
| **Formal Export** | Server-generated, scope-verified, audit-logged, legally authoritative export with ratified layout |
| **Informal Print** | `window.print()` triggered from the UI; browser-controlled output; not legally authoritative |
| **Full-result semantics** | Export returns ALL records matching the filter criteria, not just the visible page |
| **Scope-bound** | Operation is restricted to the caller's active site/warehouse scope |
| **PDF/UA** | ISO 14289-1 — accessible PDF with tagged content for screen readers |
| **Async export job** | Server-side export processing that requires polling for completion |
| **UTF-8 BOM** | Byte Order Mark (`0xEF 0xBB 0xBF`) prepended to CSV to signal UTF-8 encoding to Excel |
