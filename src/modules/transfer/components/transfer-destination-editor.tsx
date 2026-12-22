import { zodResolver } from '@hookform/resolvers/zod'
import { useMemo } from 'react'
import { FormProvider, useForm, type Resolver } from 'react-hook-form'

import { TransferDestinationSection } from '@/modules/transfer/components/transfer-destination-section'
import { resolveTransferDestinationLabel } from '@/modules/transfer/components/transfer-destination-label'
import {
  transferPetalFormSchema,
  type TransferPetalContainer,
} from '@/modules/transfer/schemas/transfer-info.schema'
import { useDocumentLifecyclePermissions } from '@/shared/documents/use-document-permissions'
import { useTransferDestinationsQuery } from '@/shared/documents/use-document-queries'
import { useUpsertTransferInfoMutation } from '@/shared/documents/use-document-transfer-info'
import type { WarehouseDocumentDetails } from '@/shared/documents/types/document-wire.types'
import { normalizeApiError } from '@/shared/services/api-error'
import { isConcurrencyConflict } from '@/shared/services/mutation-safety'
import { Button } from '@/shared/ui/button'
import { toast } from '@/shared/ui/toast-manager'

const FALLBACK_SAVE_ERROR_AR = 'تعذّر حفظ جهة التحويل.'
const SUCCESS_TOAST_AR = 'تم حفظ جهة التحويل بنجاح'

export interface TransferDestinationEditorProps {
  documentId: string
  /** The server-loaded draft; `rowVersion` guards the write and seeds the form. */
  document: WarehouseDocumentDetails
  /** Conflict-recovery entry point of the routed detail page (D-LIFE-01). */
  onConflict: () => void
}

/**
 * Editable TransferInfo petal (destination warehouse + reason) for a DRAFT
 * Transfer, mounted on the transfer detail page. It mirrors
 * {@link DraftPaperReferenceEditor}: the same Draft + `Edit` permission gate,
 * the same conflict contract, and the same rule that the server stays
 * authoritative (nothing is patched locally on success).
 *
 * The write is `PUT /warehouse-documents/{documentId}/transfer-info` with the
 * document's CURRENT `rowVersion` as `expectedRowVersion`. The destination
 * picker is the document-scoped one (never `GET /warehouses`), and the seeded
 * destination id is rendered through its resolved warehouse name (N-01).
 */
export function TransferDestinationEditor({
  documentId,
  document,
  onConflict,
}: TransferDestinationEditorProps) {
  const { isActionPermitted } = useDocumentLifecyclePermissions(document.documentType)
  const transferInfo = document.transferInfo
  // The source warehouse is a SPINE field (`document.warehouseId`), not a
  // TransferInfo member: the petal response carries only the destination and
  // the reason, and the backend derives the source from the document itself
  // (`UpsertTransferInfoCommandHandler.cs:71-75`).
  const sourceWarehouseId = document.warehouseId
  const seededDestinationWarehouseId = transferInfo?.destinationWarehouseId ?? ''
  // The seeded id has no display-name sibling on the wire. It is resolved
  // through the same document-scoped destination list the picker reads
  // (`document.view` + source access), never `GET /warehouses/{id}`: that read
  // needs `warehouse.view`, which an editor is not guaranteed to hold.
  const destinationsQuery = useTransferDestinationsQuery(documentId)

  const form = useForm<TransferPetalContainer>({
    resolver: zodResolver(transferPetalFormSchema) as Resolver<TransferPetalContainer>,
    defaultValues: {
      petal: {
        transferInfo: {
          destinationWarehouseId: seededDestinationWarehouseId,
          transferReason: transferInfo?.transferReason ?? '',
        },
      },
    },
  })
  const mutation = useUpsertTransferInfoMutation(documentId)

  // Until the list settles the picker shows a placeholder label — never the
  // raw UUID; on failure or when the id is no longer authorized it shows the
  // neutral Arabic fallback.
  const initialOption = useMemo(() => {
    if (seededDestinationWarehouseId === '') {
      return null
    }
    return {
      value: seededDestinationWarehouseId,
      label: resolveTransferDestinationLabel(
        destinationsQuery.data,
        seededDestinationWarehouseId,
        destinationsQuery.isPending,
      ).label,
    }
  }, [destinationsQuery.data, destinationsQuery.isPending, seededDestinationWarehouseId])

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await mutation.mutateAsync({
        destinationWarehouseId: values.petal.transferInfo.destinationWarehouseId,
        transferReason: values.petal.transferInfo.transferReason,
        expectedRowVersion: document.rowVersion,
      })
      toast.success({ title: SUCCESS_TOAST_AR })
    } catch (error) {
      // Only a CONCURRENT-EDIT 409 means the routed page's reload is the
      // answer; a business 409 leaves nothing stale, so it keeps its own copy.
      if (isConcurrencyConflict(error)) {
        onConflict()
      }
      const apiError = normalizeApiError(error)
      const messageAr =
        apiError.detailAr ?? (apiError.titleAr === '' ? FALLBACK_SAVE_ERROR_AR : apiError.titleAr)
      // The form stays mounted and editable: a failed write must never discard
      // what the user entered.
      form.setError('root', { message: messageAr })
      toast.error({ title: messageAr })
    }
  })

  if (document.documentStatus !== 'Draft' || !isActionPermitted('Edit')) {
    return null
  }

  return (
    <div
      id="transfer-destination-editor"
      data-slot="transfer-destination-editor"
      className="rounded-lg border border-border bg-muted/20 p-4"
    >
      <p className="mb-3 text-sm text-muted-foreground">
        مستودع الوجهة وسبب التحويل قابلان للتحرير لأن السند مسوّدة؛ عدّلهما ثم احفظ قبل الإرسال.
      </p>
      <FormProvider {...form}>
        <form onSubmit={onSubmit} noValidate className="grid gap-4">
          <TransferDestinationSection
            sourceWarehouseId={sourceWarehouseId}
            documentId={documentId}
            initialOption={initialOption}
            disabled={mutation.isPending}
          />
          <div className="flex items-center gap-3">
            <Button type="submit" loading={mutation.isPending} disabled={mutation.isPending}>
              حفظ جهة التحويل
            </Button>
          </div>
        </form>
        {form.formState.errors.root === undefined ? null : (
          <p role="alert" className="mt-3 text-sm font-medium text-destructive">
            {form.formState.errors.root.message}
          </p>
        )}
      </FormProvider>
    </div>
  )
}
