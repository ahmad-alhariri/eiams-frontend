import { reportApiError } from '@/shared/services/api-error'
import { readTransportError } from '@/shared/api/envelope'
import { IconEdit, IconPlus, IconTrash } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useRef, useState } from 'react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { MaterialUnitConversionFormDialog } from '@/modules/catalog/components/material-unit-conversion-form-dialog'
import {
  useCreateMaterialUnitConversionMutation,
  useRemoveMaterialUnitConversionMutation,
  useUpdateMaterialUnitConversionMutation,
} from '@/modules/catalog/hooks/use-catalog-mutations'
import {
  useMaterialUnitConversionsQuery,
  useUnitsOfMeasureQuery,
} from '@/modules/catalog/hooks/use-catalog-queries'
import {
  toCreateMaterialUnitConversionRequest,
  toUpdateMaterialUnitConversionRequest,
  type MaterialUnitConversionFormValues,
} from '@/modules/catalog/schemas/material-unit-conversion.schemas'
import type { Material, MaterialUnitConversion } from '@/modules/catalog/types/catalog.types'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { ContentCard } from '@/shared/layout/content-card'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import {
  ConflictRecoveryDialog,
  type ConflictRecoveryDialogCopy,
} from '@/shared/ui/conflict-recovery-dialog'
import { dataTableFeatures, DataTable } from '@/shared/ui/data-table'
import { toast } from '@/shared/ui/toast-manager'

const conversionColumnHelper = createColumnHelper<
  typeof dataTableFeatures,
  MaterialUnitConversion
>()

/**
 * The unit list behind this card is a REFERENCE load for two joins: the
 * alternative-unit label in the rows, and the base unit's `unitType` the create
 * dialog filters candidates by. Both need the whole directory, so it is asked
 * for at the backend's maximum page — 100, never more — instead of inheriting
 * the server default of 20 and silently offering a truncated picker.
 */
const UNITS_REFERENCE_PAGE = { page: 1, pageSize: MAX_WIRE_PAGE_SIZE } as const

/**
 * The ONE concurrency code the conversion routes emit.
 *
 * `MaterialUnitConversionErrors.RowVersionMismatch` ("MaterialUnitConversions.RowVersionMismatch")
 * normalizes to this string, and the backend's own concurrent-writer test pins
 * it on the 409 (`UpdateConversion_ConcurrentWritersWithSameVersion_...`).
 * Every other conversion 409 is a BUSINESS refusal (already exists, provenance
 * in use, archived) and says nothing about the selected row being stale, so it
 * must keep its ordinary Arabic error instead of this recovery.
 */
const CONVERSION_ROW_VERSION_MISMATCH_CODE = 'MATERIAL_UNIT_CONVERSIONS_ROW_VERSION_MISMATCH'

/** True only for the exact optimistic-concurrency refusal of a conversion. */
function isStaleConversionConflict(error: unknown): boolean {
  const transportError = readTransportError(error)
  return (
    transportError !== null &&
    transportError.status === 409 &&
    transportError.code === CONVERSION_ROW_VERSION_MISMATCH_CODE
  )
}

/**
 * One server refusal of a row's SELECTED revision.
 *
 * `rejectedRowVersion` is the exact token the server refused, kept so a later
 * authoritative read can tell "the row moved on" (a different revision) from
 * "this is still the refused row" (the same revision). `epoch` is the refusal's
 * own increasing identity: a read started before a NEWER refusal arrived must
 * not resolve that newer one, even when it targets the same row and token.
 */
interface RejectedConversion {
  readonly conversionId: string
  readonly rejectedRowVersion: number
  readonly epoch: number
}

/**
 * Banner copy for the blocked set. The set is blocked as a whole, so the
 * wording follows its size while the single-row case keeps its exact copy.
 */
function conversionConflictNoteAr(refreshFailed: boolean, blockedCount: number): string {
  if (refreshFailed) {
    return blockedCount === 1
      ? 'تعذّر تحميل النسخة الحالية من الخادم، ويبقى هذا التحويل غير قابل للتعديل أو الإزالة حتى تنجح إعادة التحميل.'
      : 'تعذّر تحميل النسخة الحالية من الخادم، وتبقى التحويلات المرفوضة غير قابلة للتعديل أو الإزالة حتى تنجح إعادة التحميل.'
  }
  return blockedCount === 1
    ? 'تغيّر هذا التحويل على الخادم ورُفض آخر طلب. التعديل والإزالة معطّلان لهذا الصف حتى تعيد تحميل النسخة الحالية وتراجعها.'
    : 'تغيّرت تحويلات على الخادم ورُفض آخر طلب لها. التعديل والإزالة معطّلان لهذه الصفوف حتى تعيد تحميل النسخة الحالية وتراجعها.'
}

/**
 * Neutral copy for the conversion recovery dialog.
 *
 * Like the material-update copy it asserts nothing about whether the refused
 * write was applied, because a 409 does not carry that information. It asks the
 * user to review the refreshed row before starting a NEW edit or removal: the
 * stale form was closed, so the old edits are never paired with a newer token.
 */
const CONVERSION_CONFLICT_COPY: ConflictRecoveryDialogCopy = {
  titleAr: 'تغيّر تحويل وحدة المادة على خادم النظام',
  descriptionAr:
    'رفض الخادم الطلب لأن هذا التحويل تغيّر منذ تحميله. لم يحدّد الخادم ما إذا كان الطلب قد نُفّذ من عدمه، ولا يزعم النظام ذلك أيضاً. يبقى هذا الصف غير قابل للتعديل أو الإزالة حتى تحمّل النسخة الحالية من الخادم وتراجعها، ثم تبدأ تعديلاً أو إزالة جديدة إن كانت ما تزال صحيحة.',
  recoverLabelAr: 'تحميل النسخة الحالية',
  recoveringLabelAr: 'جارٍ التحميل...',
  stayLabelAr: 'البقاء على المعروض',
  slot: 'material-unit-conversion-conflict-dialog',
}

/**
 * Manages alternative units for one material only. Factors always resolve
 * directly to the material's server-owned base unit; this is not a global UoM
 * conversion table.
 *
 * A conversion carries no status in this screen: its lifecycle ends in DELETE
 * (`useRemoveMaterialUnitConversionMutation`), not in an "Inactive" command
 * that no catalog route serves.
 */
export function MaterialUnitConversions({ material }: { material: Material }) {
  const { has } = usePermission()
  const canManage = has('catalog.manage')
  const conversionsQuery = useMaterialUnitConversionsQuery(material.id)
  const unitsQuery = useUnitsOfMeasureQuery(UNITS_REFERENCE_PAGE)
  const createMutation = useCreateMaterialUnitConversionMutation()
  const updateMutation = useUpdateMaterialUnitConversionMutation()
  const removeMutation = useRemoveMaterialUnitConversionMutation()
  const [dialogConversion, setDialogConversion] = useState<
    MaterialUnitConversion | null | undefined
  >(undefined)
  const [removalTarget, setRemovalTarget] = useState<MaterialUnitConversion | null>(null)
  /**
   * Every conversion whose SELECTED revision the server refused, one entry per
   * row and epoch. The list survives the recovery dialog being dismissed: each
   * captured row stays blocked for writes until an authoritative read resolves
   * its own epoch, while healthy rows stay usable.
   */
  const [rejectedConversions, setRejectedConversions] = useState<readonly RejectedConversion[]>([])
  /** Source of refusal epochs; a ref keeps assignment independent of renders. */
  const nextRejectedEpoch = useRef(0)
  const [isConflictDialogOpen, setIsConflictDialogOpen] = useState(false)
  const [isRefreshingConflict, setIsRefreshingConflict] = useState(false)
  /** The last authoritative reload failed; the row stays blocked and the note says so. */
  const [conflictRefreshFailed, setConflictRefreshFailed] = useState(false)

  const conversions = useMemo(() => conversionsQuery.data?.items ?? [], [conversionsQuery.data])
  const unitsById = useMemo(
    () => new Map((unitsQuery.data?.items ?? []).map((unit) => [unit.id, unit])),
    [unitsQuery.data],
  )

  /** Units already serving as this material's alternative, so the form excludes them. */
  const activeUnitIds = useMemo<ReadonlySet<string>>(
    () => new Set(conversions.map((conversion) => conversion.fromUnitId)),
    [conversions],
  )
  /**
   * The alternative unit is a flat `fromUnitId` on the conversion — there is no
   * nested unit reference any more — so the label is resolved from the unit
   * reference list. An unknown id falls back to the raw value rather than
   * rendering a blank row.
   */
  const unitLabel = useCallback(
    (unitId: string) => unitsById.get(unitId)?.name ?? unitId,
    [unitsById],
  )
  const openCreate = useCallback(() => setDialogConversion(null), [])
  const openEdit = useCallback(
    (conversion: MaterialUnitConversion) => setDialogConversion(conversion),
    [],
  )
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogConversion(undefined)
  }, [])

  /** Every captured refusal blocks its own row; siblings are untouched. */
  const isRowWriteBlocked = useCallback(
    (conversionId: string) =>
      rejectedConversions.some((entry) => entry.conversionId === conversionId),
    [rejectedConversions],
  )

  /**
   * Captures the refused row's identity and token. A refusal of the SAME row
   * replaces its earlier epoch (the newest rejected token is the one that
   * matters) while every other row keeps its own entry, so a second conflict
   * can never clear the first one.
   */
  const reportStaleConversion = useCallback((conversion: MaterialUnitConversion) => {
    nextRejectedEpoch.current += 1
    const epoch = nextRejectedEpoch.current
    setRejectedConversions((previous) => [
      ...previous.filter((entry) => entry.conversionId !== conversion.id),
      { conversionId: conversion.id, rejectedRowVersion: conversion.rowVersion, epoch },
    ])
    setConflictRefreshFailed(false)
    setIsConflictDialogOpen(true)
  }, [])

  const submitForm = useCallback(
    async (values: MaterialUnitConversionFormValues) => {
      const conversion = dialogConversion ?? null
      try {
        if (conversion === null) {
          // `toBaseUnitId` is the material's OWN base unit, supplied from the
          // record and never chosen in the form.
          await createMutation.mutateAsync({
            materialId: material.id,
            request: toCreateMaterialUnitConversionRequest(values, material.baseUnitId),
          })
          toast.success({ title: 'تمت إضافة وحدة بديلة للمادة.' })
        } else {
          // The update route binds `factor` plus the SELECTED row's
          // `expectedRowVersion`: re-pointing the units is a remove-and-add,
          // which is what the delete action below is for.
          await updateMutation.mutateAsync({
            materialId: material.id,
            conversionId: conversion.id,
            request: toUpdateMaterialUnitConversionRequest(values, conversion.rowVersion),
          })
          toast.success({ title: 'تم حفظ تعديلات التحويل.' })
        }
        setDialogConversion(undefined)
      } catch (error: unknown) {
        if (conversion !== null && isStaleConversionConflict(error)) {
          // The form's row is no longer the server's row: close it so the old
          // edits can be neither resubmitted nor paired with a newer token.
          setDialogConversion(undefined)
          reportStaleConversion(conversion)
          return
        }
        reportApiError(error)
        throw error
      }
    },
    [
      createMutation,
      dialogConversion,
      material.baseUnitId,
      material.id,
      reportStaleConversion,
      updateMutation,
    ],
  )

  /**
   * Removal is the end of a conversion's lifecycle and is irreversible, so it
   * is confirmed and the button stays busy until the server answers. The
   * SELECTED row's `rowVersion` is the required DELETE query token; a refused
   * (409) removal leaves the row untouched, with no retry or overwrite.
   */
  const confirmRemoval = useCallback(async () => {
    if (removalTarget === null) return
    try {
      await removeMutation.mutateAsync({
        materialId: material.id,
        conversionId: removalTarget.id,
        expectedRowVersion: removalTarget.rowVersion,
      })
    } catch (error: unknown) {
      const rejected = removalTarget
      // An irreversible DELETE is never retried against a token whose
      // freshness is unproven after a failure: the target is dropped, so the
      // destructive button cannot fire again with the captured version.
      setRemovalTarget(null)
      if (isStaleConversionConflict(error)) {
        reportStaleConversion(rejected)
      } else {
        reportApiError(error)
      }
      return
    }

    toast.success({ title: 'تمت إزالة التحويل نهائياً.' })
    setRemovalTarget(null)
  }, [material.id, removeMutation, removalTarget, reportStaleConversion])

  /**
   * Authoritative reload of the blocked conversion page: READ only, never a
   * resubmit.
   *
   * Only refusals captured BEFORE this read can be resolved by it: a conflict
   * reported while it is in flight gets a newer epoch and stays blocked even
   * if the returned page happens to carry a fresh revision for its row. A
   * captured refusal is unblocked when the returned revision is authoritative
   * for it: a DIFFERENT revision than the refused token, or the row absent
   * from a COMPLETE page (it is gone). The same refused token, a truncated page
   * that may hide the row, or a failed read all keep it blocked, and this same
   * action is the retry.
   */
  const reloadRejectedConversion = useCallback(() => {
    if (isRefreshingConflict) return
    const capturedEpochs = new Set(rejectedConversions.map((entry) => entry.epoch))
    const epochAtReadStart = nextRejectedEpoch.current
    setIsRefreshingConflict(true)
    setConflictRefreshFailed(false)
    void (async () => {
      try {
        const result = await conversionsQuery.refetch()
        if (result.isError || result.data === undefined) {
          setConflictRefreshFailed(true)
          return
        }
        const page = result.data
        // Absence proves deletion only when the page is the COMPLETE list:
        // on a truncated page the row may simply live on another page.
        const isComplete = page.page === 1 && !page.hasNextPage
        setRejectedConversions((previous) =>
          previous.filter((entry) => {
            if (!capturedEpochs.has(entry.epoch)) return true
            const returned = page.items.find((item) => item.id === entry.conversionId)
            if (returned === undefined) return !isComplete
            return returned.rowVersion === entry.rejectedRowVersion
          }),
        )
      } finally {
        setIsRefreshingConflict(false)
        // A conflict reported DURING this read opened its own dialog and was
        // NOT resolved by this read, so completing the read must not dismiss
        // a dialog nobody chose to close.
        if (nextRejectedEpoch.current === epochAtReadStart) {
          setIsConflictDialogOpen(false)
        }
      }
    })()
  }, [conversionsQuery, isRefreshingConflict, rejectedConversions])

  const columns = useMemo(
    () =>
      conversionColumnHelper.columns([
        conversionColumnHelper.accessor((conversion) => unitLabel(conversion.fromUnitId), {
          id: 'unit',
          header: 'الوحدة البديلة',
          cell: ({ getValue }) => (
            <span className="font-semibold text-foreground">{getValue()}</span>
          ),
        }),
        conversionColumnHelper.accessor('factor', {
          id: 'factor',
          header: `عامل التحويل إلى ${material.baseUnitSymbol}`,
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        ...(canManage
          ? [
              conversionColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => (
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`تعديل التحويل ${unitLabel(row.original.fromUnitId)}`}
                      disabled={isRowWriteBlocked(row.original.id)}
                      onClick={() => openEdit(row.original)}
                    >
                      <IconEdit aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`إزالة التحويل ${unitLabel(row.original.fromUnitId)}`}
                      disabled={isRowWriteBlocked(row.original.id)}
                      onClick={() => setRemovalTarget(row.original)}
                    >
                      <IconTrash aria-hidden />
                    </Button>
                  </div>
                ),
              }),
            ]
          : []),
      ]),
    [canManage, isRowWriteBlocked, material.baseUnitSymbol, openEdit, unitLabel],
  )

  return (
    <>
      <ContentCard
        title="الوحدات البديلة والتحويل"
        description={`كل وحدة بديلة تتحول مباشرةً إلى وحدة أساس المادة (${material.baseUnitSymbol}) بعامل خاص بهذه المادة، ولا يوجد عامل عام لوحدة القياس.`}
        action={
          canManage ? (
            <Button type="button" onClick={openCreate}>
              <IconPlus aria-hidden data-icon="inline-start" />
              إضافة وحدة بديلة
            </Button>
          ) : null
        }
      >
        {rejectedConversions.length === 0 ? null : (
          <div
            role="alert"
            className="mb-4 flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/5 p-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-sm text-foreground">
              {conversionConflictNoteAr(conflictRefreshFailed, rejectedConversions.length)}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={isRefreshingConflict}
              onClick={reloadRejectedConversion}
            >
              إعادة تحميل النسخة الحالية
            </Button>
          </div>
        )}
        <DataTable
          columns={columns}
          data={
            conversionsQuery.data === undefined
              ? conversionsQuery.isError
                ? null
                : undefined
              : [...conversions]
          }
          isLoading={conversionsQuery.isLoading}
          isError={conversionsQuery.isError}
          onRetry={() => void conversionsQuery.refetch()}
          errorTitle="تعذّر تحميل تحويلات وحدات المادة"
          errorMessage="تعذّر جلب الوحدات البديلة لهذه المادة. حاول مرة أخرى."
          emptyTitle="لا توجد وحدات بديلة"
          emptyDescription={`تستخدم المادة حاليًا وحدة الأساس ${material.baseUnitSymbol} فقط.`}
          emptyAction={
            canManage ? <Button onClick={openCreate}>إضافة وحدة بديلة</Button> : undefined
          }
        />
        <ReferenceLimitNote
          loadedCount={unitsQuery.data?.items.length}
          totalCount={unitsQuery.data?.totalItems}
          hint="تُختار الوحدة البديلة من أول مئة وحدة قياس فقط."
        />
      </ContentCard>
      <MaterialUnitConversionFormDialog
        open={dialogConversion !== undefined}
        material={material}
        conversion={dialogConversion ?? null}
        activeUnitIds={activeUnitIds}
        units={unitsQuery.data?.items ?? []}
        isUnitsLoading={unitsQuery.isLoading}
        isUnitsError={unitsQuery.isError}
        isPending={createMutation.isPending || updateMutation.isPending}
        onOpenChange={closeDialog}
        onSubmit={submitForm}
      />
      <ConfirmDialog
        open={removalTarget !== null}
        onOpenChange={(open) => !open && setRemovalTarget(null)}
        title="إزالة وحدة بديلة"
        message={
          removalTarget === null
            ? ''
            : `سيُحذف عامل التحويل الخاص بـ ${unitLabel(removalTarget.fromUnitId)} نهائياً، ولن تُحتسب هذه الوحدة في حركات المادة بعد الإزالة. لا يمكن استرجاع التحويل.`
        }
        confirmLabel="إزالة التحويل"
        variant="destructive"
        busy={removeMutation.isPending}
        onConfirm={() => void confirmRemoval()}
      />
      {isConflictDialogOpen ? (
        <ConflictRecoveryDialog
          {...CONVERSION_CONFLICT_COPY}
          isRefreshing={isRefreshingConflict}
          onRecover={reloadRejectedConversion}
          onDismiss={() => setIsConflictDialogOpen(false)}
        />
      ) : null}
    </>
  )
}
