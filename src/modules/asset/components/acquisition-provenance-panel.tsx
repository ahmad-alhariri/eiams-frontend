import type { AssetDetails } from '@/modules/asset/types/asset.types'
import { ContentCard } from '@/shared/layout/content-card'
import { formatDate } from '@/shared/utils/format'

export interface AcquisitionProvenancePanelProps {
  asset: AssetDetails
}

/**
 * Acquisition provenance panel: the origin record of one asset — the receiving
 * document that created it, plus the acquisition and warranty dates captured
 * at reception.
 *
 * The receipt reference is the meaningful identifier and is rendered exactly
 * as the server sent it; the raw receipt/document ids are never printed. The
 * receipt row appears only when a receipt reference exists, while the
 * acquisition and warranty dates are independent of the receipt and are
 * always shown (`—` when the server sent no value).
 */
export function AcquisitionProvenancePanel({ asset }: AcquisitionProvenancePanelProps) {
  const hasReceiptReference = asset.receiptDocumentReference !== null

  return (
    <ContentCard
      title="مصدر الاقتناء"
      description="سند الاستلام الذي أنشأ هذا الأصل وتواريخ الاقتناء والضمان المسجّلة عند الاستلام."
    >
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        {hasReceiptReference ? (
          <div className="border-b border-border pb-4 sm:border-b-0 sm:col-span-2 lg:col-span-3">
            <dt className="text-sm font-medium text-muted-foreground">سند الاستلام المرجعي</dt>
            <dd className="mt-1.5 text-base font-medium text-foreground" dir="ltr">
              <span className="text-sm">{asset.receiptDocumentReference}</span>
            </dd>
          </div>
        ) : null}
        <div className="border-b border-border pb-4 sm:border-b-0">
          <dt className="text-sm font-medium text-muted-foreground">تاريخ الاقتناء</dt>
          <dd className="mt-1.5 text-base font-medium text-foreground" dir="ltr">
            {/* A DateOnly ("2024-03-01") goes through the shared date
                formatter, like every other date in the module. */}
            {formatDate(asset.acquisitionDate)}
          </dd>
        </div>
        <div className="border-b border-border pb-4 last:border-b-0 sm:border-b-0">
          <dt className="text-sm font-medium text-muted-foreground">انتهاء الضمان</dt>
          <dd className="mt-1.5 text-base font-medium text-foreground" dir="ltr">
            {asset.warrantyExpiry === null ? '—' : formatDate(asset.warrantyExpiry)}
          </dd>
        </div>
      </dl>
    </ContentCard>
  )
}
