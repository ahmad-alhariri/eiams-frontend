import { Link, useParams } from 'react-router'

import { TransferCustodyDialog } from '@/modules/custody/components/transfer-custody-dialog'
import { CustodyStatusBadge } from '@/modules/custody/components/custody-status-badge'
import {
  CUSTODY_ROW_SCAN_FAILURE_MESSAGES_AR,
  useCustodyRowQuery,
} from '@/modules/custody/hooks/use-custody-row-query'
import { custodyMaterialKindLabelAr } from '@/modules/custody/custody-status-labels'
import {
  custodyHolderTypeLabelAr,
  formatCustodyHolder,
} from '@/modules/custody/utils/custody-holder-display'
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
import { formatDateTime } from '@/shared/utils/format'

/**
 * Custody detail page: one active or historical custody row with its holder
 * and asset context. The responsibility transfer flow composes here as a
 * dialog gated by `custody.assign`.
 *
 * The live row is flat: `holderDisplayName` + `holderType`/`holderId` for the
 * holder, `subjectId` for the asset the row is about, and `fromUtc` / `toUtc`
 * for the custody period.
 */
export default function CustodyDetailPage() {
  const { custodyId } = useParams<{ custodyId: string }>()
  const rowQuery = useCustodyRowQuery(custodyId)
  const row = rowQuery.data
  const { has } = usePermission()
  const canTransfer = has('custody.assign') && row?.status === 'Active'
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
            : `${row.assetNumber ?? row.materialNameAr} — ${formatCustodyHolder(row).label}`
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
            <Button
              type="button"
              variant="outline"
              onClick={() => void rowQuery.refetch()}
            >
              إعادة المحاولة
            </Button>
          }
        />
      ) : (
        <>
          <ContentCard title="بيانات العهدة">
            <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              <DetailField label="رقم الأصل">
                {row.assetNumber === null ? (
                  <span>{row.materialNameAr}</span>
                ) : (
                  <Link
                    className="font-mono text-sm font-semibold underline-offset-4 hover:underline"
                    to={ROUTE_PATHS.assetDetail.replace(':assetId', row.subjectId)}
                  >
                    <span dir="ltr">{row.assetNumber}</span>
                  </Link>
                )}
              </DetailField>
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
              description="تحويل هذه العهدة إلى حائز آخر داخل النطاق؛ يُغلق السطر الحالي ويُفتح سطر جديد للحائز الجديد."
            >
              <TransferCustodyDialog custody={row} canTransfer={canTransfer} />
            </ContentCard>
          ) : null}
        </>
      )}
    </div>
  )
}
