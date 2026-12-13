import { IconArrowRight } from '@tabler/icons-react'
import { useCallback } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { stockMovementTypeLabelAr } from '@/modules/inventory/components/stock-movement-labels'
import type { StockMovement } from '@/modules/inventory/types/inventory.api-types'
import { useStockMovementQuery } from '@/modules/inventory/hooks/use-inventory-queries'
import { arabicCopyForCode } from '@/shared/api/error-copy-ar'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'
import { normalizeApiError } from '@/shared/services/api-error'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { formatDateTime, formatNumber } from '@/shared/utils/format'

function formatSignedDelta(quantityDelta: number): string {
  const formatted = formatNumber(quantityDelta, { maxFractionDigits: 3 })
  return quantityDelta > 0 ? `+${formatted}` : formatted
}

/**
 * Existing warehouse-document detail route for a movement, resolved from its
 * `movementType` (the contract carries no document type of its own): both
 * transfer legs belong to the one transfer document and both adjustment
 * legs to the one adjustment document. A movement type with no resolvable
 * document route yields `null` so the caller can omit the link instead of
 * printing a raw document id.
 */
function documentPathForMovement(movement: StockMovement): string | null {
  switch (movement.movementType) {
    case 'Receipt':
      return ROUTE_PATHS.documentReceivingDetail.replace(':documentId', movement.documentId)
    case 'Issue':
      return ROUTE_PATHS.documentIssueDetail.replace(':documentId', movement.documentId)
    case 'TransferIn':
    case 'TransferOut':
      return ROUTE_PATHS.documentTransferDetail.replace(':documentId', movement.documentId)
    case 'Opening':
      return ROUTE_PATHS.documentOpeningDetail.replace(':documentId', movement.documentId)
    case 'AdjustmentIn':
    case 'AdjustmentOut':
      return ROUTE_PATHS.adjustmentDetail.replace(':adjustmentId', movement.documentId)
    default:
      return null
  }
}

/**
 * Scope-authorized immutable stock-movement provenance. The movement contract
 * exposes a document reference and id only; the id is used solely as the
 * target of the existing document detail route above and is never printed,
 * and the raw line id is not displayed at all.
 */
function StockMovementDetailPage() {
  const { movementId } = useParams<{ movementId: string }>()
  const navigate = useNavigate()
  const movementQuery = useStockMovementQuery(movementId)
  const movement = movementQuery.data
  const documentPath = movement === undefined ? null : documentPathForMovement(movement)
  const returnToMovements = useCallback(() => navigate(ROUTE_PATHS.inventoryMovements), [navigate])

  if (movementId === undefined || movementId === '') {
    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader title="تفاصيل حركة المخزون" />
        <ErrorState
          title="تعذّر تحديد الحركة"
          description="رابط الحركة غير مكتمل. ارجع إلى سجل الحركات ثم اختر سجلاً صالحاً."
          action={
            <Button type="button" onClick={returnToMovements}>
              العودة إلى الحركات
            </Button>
          }
        />
      </div>
    )
  }

  if (movementQuery.isPending) {
    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader title="تفاصيل حركة المخزون" />
        <ContentCard>
          <LoadingSpinner className="min-h-48" label="جارٍ تحميل تفاصيل الحركة..." />
        </ContentCard>
      </div>
    )
  }

  if (movementQuery.isError || movement === undefined) {
    const apiError = normalizeApiError(movementQuery.error)
    const isNotFound = apiError.status === 404
    const title = isNotFound ? 'الحركة غير متاحة' : 'تعذّر تحميل تفاصيل الحركة'
    // Prefer the shared code table's copy; `detailAr` is null for many codes
    // (including a 401), so its `titleAr` is what keeps the message specific.
    // The connection sentence remains only for a code the table does not cover.
    const sharedCopy = arabicCopyForCode(apiError.code)
    const description = isNotFound
      ? 'لا تتوفر هذه الحركة ضمن نطاق العمل الحالي، أو لم تعد موجودة.'
      : (sharedCopy?.detailAr ??
        sharedCopy?.titleAr ??
        apiError.detailAr ??
        'تعذّر جلب بيانات الحركة. تحقق من الاتصال ثم أعد المحاولة.')

    return (
      <div dir="rtl" className="min-w-0">
        <PageHeader title="تفاصيل حركة المخزون" />
        <ErrorState
          title={title}
          description={description}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {!isNotFound ? (
                <Button type="button" onClick={() => void movementQuery.refetch()}>
                  إعادة المحاولة
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={returnToMovements}>
                العودة إلى الحركات
              </Button>
            </div>
          }
        />
      </div>
    )
  }

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="تفاصيل حركة المخزون"
        subtitle={`${movement.warehouseName} — ${movement.materialNameAr}`}
        actions={
          <Button type="button" variant="outline" onClick={returnToMovements}>
            <IconArrowRight aria-hidden data-icon="inline-start" />
            العودة إلى الحركات
          </Button>
        }
      />

      <ContentCard
        title="إثبات مصدر الحركة"
        description="بيانات للقراءة فقط ضمن نطاق العمل الحالي، كما يعرضها الخادم."
      >
        <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          <DetailField label="المستودع">{movement.warehouseName}</DetailField>
          <DetailField label="المادة">{movement.materialNameAr}</DetailField>
          <DetailField label="نوع الحركة">
            <Badge variant="outline">{stockMovementTypeLabelAr(movement.movementType)}</Badge>
          </DetailField>
          <DetailField label="التغير في الرصيد" ltr>
            <span
              className={
                movement.quantityDelta < 0
                  ? 'font-semibold text-destructive'
                  : 'font-semibold text-success'
              }
            >
              {formatSignedDelta(movement.quantityDelta)}
            </span>
          </DetailField>
          <DetailField label="تاريخ الترحيل">{formatDateTime(movement.postedAtUtc)}</DetailField>
          {/* No "رُحّلت بواسطة" row: `postedBy` is a bare user GUID and the
              movement projection carries no display name to resolve it to,
              so the field is omitted rather than printing a raw GUID. */}
          <DetailField label="مرجع المستند" ltr>
            <span className="break-all">{movement.documentReferenceNumber ?? '—'}</span>
          </DetailField>
          {documentPath !== null ? (
            <DetailField label="المستند">
              <Link
                to={documentPath}
                className="font-medium text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                عرض المستند
              </Link>
            </DetailField>
          ) : null}
          {/* No movement-id row: this card is a business-provenance grid, not
              a technical-identifiers block, so the bare movement GUID is
              omitted instead of printed. */}
        </dl>
      </ContentCard>
    </div>
  )
}

export default StockMovementDetailPage
