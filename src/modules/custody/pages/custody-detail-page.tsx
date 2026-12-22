import { Link, useParams } from 'react-router'

import { TransferCustodyDialog } from '@/modules/custody/components/transfer-custody-dialog'
import { CustodyStatusBadge } from '@/modules/custody/components/custody-status-badge'
import {
  CUSTODY_ROW_SCAN_FAILURE_MESSAGES_AR,
  useCustodyRowQuery,
} from '@/modules/custody/hooks/use-custody-row-query'
import { custodyMaterialKindLabelAr } from '@/modules/custody/custody-status-labels'
import type { Custody, CustodySubjectType } from '@/modules/custody/types/custody.types'
import {
  custodyHolderTypeLabelAr,
  formatCustodyHolder,
} from '@/modules/custody/utils/custody-holder-display'
import { formatCustodyWarehouse } from '@/modules/custody/utils/custody-warehouse-display'
import { isMaterialKind, policyDescription } from '@/shared/catalog/material-kind-policy'
import { Button } from '@/shared/ui/button'
import { ROUTE_METADATA, ROUTE_PATHS } from '@/config/routes'
import { arabicCopyForCode } from '@/shared/api/error-copy-ar'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { normalizeApiError } from '@/shared/services/api-error'
import { formatDateTime, formatNumber } from '@/shared/utils/format'

/** The subject field's Arabic label, by subject kind. */
const SUBJECT_FIELD_LABELS_AR = {
  Asset: 'رقم الأصل',
  TrackedUnit: 'الرقم التسلسلي',
  MaterialQuantity: 'المادة',
} as const satisfies Record<CustodySubjectType, string>

/**
 * The row's ONE human identifier, by subject type: an Asset's asset number, a
 * TrackedUnit's serial number, a MaterialQuantity's material name. Every branch
 * falls back to the material name, so a nullable wire field is never rendered
 * as `null`.
 */
function subjectIdentifier(row: Custody): string {
  switch (row.subjectType) {
    case 'Asset':
      return row.assetNumber ?? row.materialNameAr
    case 'TrackedUnit':
      return row.serialNumber ?? row.materialNameAr
    case 'MaterialQuantity':
      return row.materialNameAr
  }
}

/**
 * Whether the live transfer endpoint accepts this row. Mirrors the domain
 * guards: an Asset custody must be `Active`; a TrackedUnit must be `Issued`
 * (`TrackedMaterialUnit.Transfer`); an allocation must be `Active` with
 * quantity still in custody (`DurableCustodyAllocation.Transfer`).
 */
function isTransferable(row: Custody): boolean {
  switch (row.subjectType) {
    case 'Asset':
      return row.status === 'Active'
    case 'TrackedUnit':
      return row.status === 'Issued'
    case 'MaterialQuantity':
      return row.status === 'Active' && row.activeQuantity > 0
    default:
      return false
  }
}

/**
 * Custody detail page: one active or historical custody row with its holder
 * and subject context, for every subject kind the register lists (Asset,
 * TrackedUnit, MaterialQuantity). The responsibility transfer flow composes
 * here as a dialog gated by `custody.assign`.
 *
 * The live row is flat: `holderDisplayName` + `holderType`/`holderId` for the
 * holder, `subjectId` for the subject the row is about (the asset id, or the
 * tracked unit / allocation id, which equals `custodyId`), and `fromUtc` /
 * `toUtc` for the custody period.
 */
export default function CustodyDetailPage() {
  const { custodyId } = useParams<{ custodyId: string }>()
  const rowQuery = useCustodyRowQuery(custodyId)
  const row = rowQuery.data
  const { has } = usePermission()
  const canTransfer =
    has('custody.assign') && row !== null && row !== undefined && isTransferable(row)
  const materialKind =
    row !== null && row !== undefined && isMaterialKind(row.materialKind) ? row.materialKind : null

  // A missing row and a failed load are DIFFERENT facts, and the shared copy
  // table owns the Arabic for both: the server's `CUSTODIES_NOT_FOUND` for a
  // row that does not exist, and the mapped copy of whatever 404 the server
  // answered. The page's own "تعذّر تحميل العهدة" stays for a genuine load
  // failure, so the two never wear the same sentence.
  const custodyError = rowQuery.isError ? normalizeApiError(rowQuery.error) : null
  const isNotFound = custodyError !== null ? custodyError.status === 404 : row === null
  const custodyErrorTitle = isNotFound
    ? (custodyError?.titleAr ??
      arabicCopyForCode('CUSTODIES_NOT_FOUND')?.titleAr ??
      'تعذّر تحميل العهدة')
    : 'تعذّر تحميل العهدة'
  // A bounded-scan failure carries its own specific Arabic sentence; it is
  // neither "not found" nor a generic load failure.
  const scanFailureMessage =
    rowQuery.error instanceof Error &&
    CUSTODY_ROW_SCAN_FAILURE_MESSAGES_AR.includes(rowQuery.error.message)
      ? rowQuery.error.message
      : null
  const custodyErrorDescription =
    scanFailureMessage ??
    (isNotFound
      ? (custodyError?.detailAr ?? 'لا توجد عهدة بهذا المعرّف ضمن نطاق العمل الحالي.')
      : 'تعذّر جلب تفاصيل هذه العهدة. حاول مرة أخرى.')
  const holder = row ? formatCustodyHolder(row) : null

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title={ROUTE_METADATA.custodyDetail.labelAr}
        subtitle={
          row === undefined || row === null
            ? undefined
            : `${subjectIdentifier(row)} — ${formatCustodyHolder(row).label}`
        }
        toolbar={
          row === undefined || row === null ? null : <CustodyStatusBadge status={row.status} />
        }
      />

      {rowQuery.isLoading ? (
        <LoadingSpinner className="min-h-48" label="جارٍ تحميل تفاصيل العهدة..." />
      ) : rowQuery.isError || row === null || row === undefined ? (
        <ErrorState
          title={custodyErrorTitle}
          description={custodyErrorDescription}
          action={
            <Button type="button" variant="outline" onClick={() => void rowQuery.refetch()}>
              إعادة المحاولة
            </Button>
          }
        />
      ) : (
        <>
          <ContentCard title="بيانات العهدة">
            <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              <DetailField label={SUBJECT_FIELD_LABELS_AR[row.subjectType]}>
                {row.subjectType === 'Asset' && row.assetNumber !== null ? (
                  <Link
                    className="font-mono text-sm font-semibold underline-offset-4 hover:underline"
                    to={ROUTE_PATHS.assetDetail.replace(':assetId', row.subjectId)}
                  >
                    <span dir="ltr">{row.assetNumber}</span>
                  </Link>
                ) : (
                  <span
                    className="text-sm font-semibold"
                    dir={row.subjectType === 'TrackedUnit' ? 'ltr' : undefined}
                  >
                    {subjectIdentifier(row)}
                  </span>
                )}
              </DetailField>
              {row.subjectType === 'MaterialQuantity' ? (
                <DetailField label="المتبقي في العهدة">
                  {formatNumber(row.activeQuantity, { maxFractionDigits: 3 })}
                </DetailField>
              ) : null}
              <DetailField label="الحائز">
                <span title={holder?.title}>
                  {holder?.label}
                  {holder?.secondary !== undefined ? (
                    <span className="text-muted-foreground"> — {holder.secondary}</span>
                  ) : null}
                </span>
              </DetailField>
              <DetailField label="نوع الحائز">
                {custodyHolderTypeLabelAr(row.holderType)}
              </DetailField>
              <DetailField label="نوع الحفظ">
                {row.custodyKind === 'Personal' ? 'حفظ شخصي' : 'حفظ تشغيلي'}
              </DetailField>
              {/* A warehouseless asset serves null warehouse fields; the
                  Arabic placeholder keeps the grid free of a raw `null`. */}
              <DetailField label="المستودع">{formatCustodyWarehouse(row)}</DetailField>
              <DetailField label="تصنيف المادة">
                {custodyMaterialKindLabelAr(row.materialKind)}
              </DetailField>
              <DetailField label="بداية العهدة" ltr>
                {formatDateTime(row.fromUtc)}
              </DetailField>
              <DetailField label="نهاية العهدة" ltr={row.toUtc !== null}>
                {row.toUtc === null ? '—' : formatDateTime(row.toUtc)}
              </DetailField>
              {/* The live custody row carries the issue document's REFERENCE
                  number (`systemReferenceNumber`); the raw document guid is
                  never rendered. */}
              <DetailField label="سند الصرف المرجعي" ltr>
                {row.systemReferenceNumber === null ? (
                  '—'
                ) : (
                  <span className="font-mono text-sm">{row.systemReferenceNumber}</span>
                )}
              </DetailField>
            </dl>
            {materialKind === null ? null : (
              <p className="mt-4 text-sm text-muted-foreground">
                {policyDescription(materialKind)}
              </p>
            )}
          </ContentCard>

          {canTransfer ? (
            <ContentCard
              title="مبادلة مسؤولية العهدة"
              description={
                row.subjectType === 'Asset'
                  ? 'تحويل هذه العهدة إلى حائز آخر داخل النطاق؛ يُغلق السطر الحالي ويُفتح سطر جديد للحائز الجديد.'
                  : 'نقل مسؤولية هذه المعمرة إلى حائز آخر داخل النطاق؛ يُسجَّل النقل في سجل العهدة.'
              }
            >
              <TransferCustodyDialog custody={row} canTransfer={canTransfer} />
            </ContentCard>
          ) : null}
        </>
      )}
    </div>
  )
}
