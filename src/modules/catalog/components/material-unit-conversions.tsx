import { reportApiError } from '@/shared/services/api-error'
import { IconArchive, IconEdit, IconPlus, IconRefresh, IconTrash } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { MaterialUnitConversionFormDialog } from '@/modules/catalog/components/material-unit-conversion-form-dialog'
import {
  useCreateMaterialUnitConversionMutation,
  useArchiveMaterialUnitConversionMutation,
  useRemoveMaterialUnitConversionMutation,
  useReplaceMaterialUnitConversionMutation,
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
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { ContentCard } from '@/shared/layout/content-card'
import { readTransportError } from '@/shared/api/envelope'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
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

function isConversionRowVersionConflict(error: unknown): boolean {
  const transportError = readTransportError(error)
  return (
    transportError?.status === 409 && transportError.code?.endsWith('ROW_VERSION_MISMATCH') === true
  )
}

/**
 * Manages alternative units for one material only. Factors always resolve
 * directly to the material's server-owned base unit; this is not a global UoM
 * conversion table.
 *
 * Archived conversions remain readable in the opt-in history view. Operational
 * consumers use a separate active-only query cache entry.
 */
export function MaterialUnitConversions({ material }: { material: Material }) {
  const { has } = usePermission()
  const canManage = has('catalog.manage')
  const pagination = useServerPagination()
  const [includeArchived, setIncludeArchived] = useState(false)
  const [dialogState, setDialogState] = useState<
    | { mode: 'create'; conversion: null }
    | { mode: 'update' | 'replace'; conversion: MaterialUnitConversion }
    | null
  >(null)
  const [removalTarget, setRemovalTarget] = useState<MaterialUnitConversion | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<MaterialUnitConversion | null>(null)
  const conversionsQuery = useMaterialUnitConversionsQuery(material.id, {
    page: pagination.page,
    pageSize: pagination.pageSize,
    includeArchived,
  })
  const activeConversionsForCreateQuery = useMaterialUnitConversionsQuery(
    material.id,
    { includeArchived: false },
    {
      enabled: dialogState?.mode === 'create',
      allPages: true,
    },
  )
  const unitsQuery = useUnitsOfMeasureQuery(UNITS_REFERENCE_PAGE)
  const createMutation = useCreateMaterialUnitConversionMutation()
  const updateMutation = useUpdateMaterialUnitConversionMutation()
  const archiveMutation = useArchiveMaterialUnitConversionMutation()
  const replaceMutation = useReplaceMaterialUnitConversionMutation()
  const removeMutation = useRemoveMaterialUnitConversionMutation()

  const conversions = useMemo(() => conversionsQuery.data?.items ?? [], [conversionsQuery.data])
  const unitsById = useMemo(
    () => new Map((unitsQuery.data?.items ?? []).map((unit) => [unit.id, unit])),
    [unitsQuery.data],
  )

  /** Complete active-only set used for creation, never the paginated table rows. */
  const activeUnitIds = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        (activeConversionsForCreateQuery.data?.items ?? []).map(
          (conversion) => conversion.fromUnitId,
        ),
      ),
    [activeConversionsForCreateQuery.data],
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
  const openCreate = useCallback(() => setDialogState({ mode: 'create', conversion: null }), [])
  const openEdit = useCallback(
    (conversion: MaterialUnitConversion) => setDialogState({ mode: 'update', conversion }),
    [],
  )
  const openReplace = useCallback(
    (conversion: MaterialUnitConversion) => setDialogState({ mode: 'replace', conversion }),
    [],
  )
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogState(null)
  }, [])

  const handleStaleConflict = useCallback(async () => {
    setDialogState(null)
    setRemovalTarget(null)
    setArchiveTarget(null)
    const refreshed = await conversionsQuery.refetch()
    toast.error({
      title: refreshed.isError
        ? 'تغيّر التحويل منذ تحميله وتعذّر تحديث القائمة. أعد تحميلها قبل اتخاذ إجراء جديد.'
        : 'تغيّر التحويل منذ تحميله. حُدّثت القائمة؛ راجع الصف الحالي قبل المحاولة مجدداً.',
    })
  }, [conversionsQuery])

  const submitForm = useCallback(
    async (values: MaterialUnitConversionFormValues) => {
      const currentDialog = dialogState
      try {
        if (currentDialog === null || currentDialog.mode === 'create') {
          // `toBaseUnitId` is the material's OWN base unit, supplied from the
          // record and never chosen in the form.
          await createMutation.mutateAsync({
            materialId: material.id,
            request: toCreateMaterialUnitConversionRequest(values, material.baseUnitId),
          })
          toast.success({ title: 'تمت إضافة وحدة بديلة للمادة.' })
        } else if (currentDialog.mode === 'update') {
          await updateMutation.mutateAsync({
            materialId: material.id,
            conversionId: currentDialog.conversion.id,
            request: toUpdateMaterialUnitConversionRequest(
              values,
              currentDialog.conversion.rowVersion,
            ),
          })
          toast.success({ title: 'تم حفظ تعديلات التحويل.' })
        } else {
          await replaceMutation.mutateAsync({
            materialId: material.id,
            conversionId: currentDialog.conversion.id,
            request: {
              factor: values.factor,
              expectedRowVersion: currentDialog.conversion.rowVersion,
            },
          })
          toast.success({ title: 'تم استبدال التحويل وإنشاء نسخة نشطة جديدة.' })
        }
        setDialogState(null)
      } catch (error: unknown) {
        if (isConversionRowVersionConflict(error)) {
          await handleStaleConflict()
          return
        }
        reportApiError(error)
        throw error
      }
    },
    [
      createMutation,
      dialogState,
      handleStaleConflict,
      material.baseUnitId,
      material.id,
      replaceMutation,
      updateMutation,
    ],
  )

  /**
   * Removal is irreversible and subject to the server's provenance-in-use guard,
   * so it is confirmed and busy until the request completes.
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
      if (isConversionRowVersionConflict(error)) {
        await handleStaleConflict()
        return
      }
      reportApiError(error)
      return
    }

    toast.success({ title: 'تمت إزالة التحويل نهائياً.' })
    setRemovalTarget(null)
  }, [handleStaleConflict, material.id, removeMutation, removalTarget])

  const confirmArchive = useCallback(async () => {
    if (archiveTarget === null) return
    try {
      await archiveMutation.mutateAsync({
        materialId: material.id,
        conversionId: archiveTarget.id,
        request: { expectedRowVersion: archiveTarget.rowVersion },
      })
    } catch (error: unknown) {
      if (isConversionRowVersionConflict(error)) {
        await handleStaleConflict()
        return
      }
      reportApiError(error)
      return
    }
    toast.success({ title: 'تمت أرشفة التحويل. لم يُنشأ بديل نشط.' })
    setArchiveTarget(null)
  }, [archiveMutation, archiveTarget, handleStaleConflict, material.id])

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
        conversionColumnHelper.accessor('status', {
          id: 'status',
          header: 'الحالة',
          cell: ({ getValue }) => (getValue() === 'Active' ? 'نشط' : 'مؤرشف'),
        }),
        ...(canManage
          ? [
              conversionColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => {
                  const conversion = row.original
                  if (conversion.status === 'Archived') {
                    return <span className="text-sm text-muted-foreground">للقراءة فقط</span>
                  }
                  const label = unitLabel(conversion.fromUnitId)
                  return (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`تعديل التحويل ${label}`}
                        disabled={conversionsQuery.isPlaceholderData}
                        onClick={() => openEdit(conversion)}
                      >
                        <IconEdit aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`استبدال التحويل ${label}`}
                        disabled={conversionsQuery.isPlaceholderData}
                        onClick={() => openReplace(conversion)}
                      >
                        <IconRefresh aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`أرشفة التحويل ${label}`}
                        disabled={conversionsQuery.isPlaceholderData}
                        onClick={() => setArchiveTarget(conversion)}
                      >
                        <IconArchive aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`إزالة التحويل ${label}`}
                        disabled={conversionsQuery.isPlaceholderData}
                        onClick={() => setRemovalTarget(conversion)}
                      >
                        <IconTrash aria-hidden />
                      </Button>
                    </div>
                  )
                },
              }),
            ]
          : []),
      ]),
    [
      canManage,
      conversionsQuery.isPlaceholderData,
      material.baseUnitSymbol,
      openEdit,
      openReplace,
      unitLabel,
    ],
  )

  return (
    <>
      <ContentCard
        title="الوحدات البديلة والتحويل"
        description={`كل وحدة بديلة تتحول مباشرةً إلى وحدة أساس المادة (${material.baseUnitSymbol}) بعامل خاص بهذه المادة، ولا يوجد عامل عام لوحدة القياس.`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              aria-pressed={includeArchived}
              onClick={() => {
                pagination.setPage(1)
                setIncludeArchived((current) => !current)
              }}
            >
              {includeArchived ? 'إخفاء السجل المؤرشف' : 'إظهار السجل المؤرشف'}
            </Button>
            {canManage ? (
              <Button type="button" onClick={openCreate}>
                <IconPlus aria-hidden data-icon="inline-start" />
                إضافة وحدة بديلة
              </Button>
            ) : null}
          </div>
        }
      >
        <DataTableServer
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
          isFetching={conversionsQuery.isFetching}
          onRetry={() => void conversionsQuery.refetch()}
          errorTitle="تعذّر تحميل تحويلات وحدات المادة"
          errorMessage="تعذّر جلب الوحدات البديلة لهذه المادة. حاول مرة أخرى."
          emptyTitle="لا توجد وحدات بديلة"
          emptyDescription={
            includeArchived
              ? 'لا توجد تحويلات نشطة أو مؤرشفة في السجل.'
              : `تستخدم المادة حاليًا وحدة الأساس ${material.baseUnitSymbol} فقط.`
          }
          emptyAction={
            canManage ? <Button onClick={openCreate}>إضافة وحدة بديلة</Button> : undefined
          }
          page={pagination.page}
          pageSize={pagination.pageSize}
          totalCount={conversionsQuery.data?.totalItems}
          totalPages={conversionsQuery.data?.totalPages ?? 1}
          onPageChange={pagination.setPage}
          onPageSizeChange={pagination.setPageSize}
        />
        <ReferenceLimitNote
          loadedCount={unitsQuery.data?.items.length}
          totalCount={unitsQuery.data?.totalItems}
          hint="تُختار الوحدة البديلة من أول مئة وحدة قياس فقط."
        />
      </ContentCard>
      <MaterialUnitConversionFormDialog
        open={dialogState !== null}
        material={material}
        conversion={dialogState?.conversion ?? null}
        mode={dialogState?.mode ?? 'create'}
        activeUnitIds={activeUnitIds}
        isActiveConversionsLoading={
          dialogState?.mode === 'create' &&
          (activeConversionsForCreateQuery.isPending || activeConversionsForCreateQuery.isFetching)
        }
        isActiveConversionsError={
          dialogState?.mode === 'create' && activeConversionsForCreateQuery.isError
        }
        units={unitsQuery.data?.items ?? []}
        isUnitsLoading={unitsQuery.isLoading}
        isUnitsError={unitsQuery.isError}
        isPending={
          createMutation.isPending || updateMutation.isPending || replaceMutation.isPending
        }
        onOpenChange={closeDialog}
        onSubmit={submitForm}
      />
      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        title="أرشفة تحويل وحدة"
        message="سيُحفظ هذا التحويل في السجل المؤرشف ولن يبقى له بديل نشط تلقائياً. إذا أردت عاملاً جديداً نشطاً فاختر استبدال التحويل بدلاً من الأرشفة. لا يمكن التراجع عن الأرشفة."
        confirmLabel="أرشفة التحويل"
        variant="destructive"
        busy={archiveMutation.isPending}
        onConfirm={() => void confirmArchive()}
      />
      <ConfirmDialog
        open={removalTarget !== null}
        onOpenChange={(open) => !open && setRemovalTarget(null)}
        title="إزالة وحدة بديلة"
        message={
          removalTarget === null
            ? ''
            : `سيُحذف عامل التحويل الخاص بـ ${unitLabel(removalTarget.fromUnitId)} نهائياً. يرفض الخادم الإزالة إذا استُخدم التحويل في سند مقدم أو مرحّل أو معكوس أو في حركة مخزنية. لا يمكن استرجاعه.`
        }
        confirmLabel="إزالة التحويل"
        variant="destructive"
        busy={removeMutation.isPending}
        onConfirm={() => void confirmRemoval()}
      />
    </>
  )
}
