import { IconArchive, IconCheck, IconEdit, IconPlus, IconUserOff } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useInRouterContext } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { MaterialFormDialog } from '@/modules/catalog/components/material-form-dialog'
import { MaterialStatusBadge } from '@/modules/catalog/components/material-status-badge'
import {
  useCreateMaterialMutation,
  useSetMaterialStatusMutation,
  useMaterialUpdateWithConflict,
} from '@/modules/catalog/hooks/use-catalog-mutations'
import {
  useMaterialFamiliesQuery,
  useMaterialsQuery,
  useUnitsOfMeasureQuery,
} from '@/modules/catalog/hooks/use-catalog-queries'
import {
  MATERIAL_KIND_LABELS,
  MATERIAL_KIND_OPTIONS,
  TRACKING_TYPE_LABELS,
} from '@/modules/catalog/constants/catalog-labels'
import { isMaterialKind } from '@/modules/catalog/constants/material-kind-policy'
import {
  toCreateMaterialRequest,
  toUpdateMaterialRequest,
  type MaterialFormValues,
} from '@/modules/catalog/schemas/material.schemas'
import type {
  ListMaterialsQuery,
  Material,
  MaterialKind,
  MaterialStatus,
} from '@/modules/catalog/types/catalog.types'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { reportApiError } from '@/shared/services/api-error'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { toast } from '@/shared/ui/toast-manager'
import { pageRows } from '@/shared/utils/table-data'

const materialColumnHelper = createColumnHelper<typeof dataTableFeatures, Material>()

function isMaterialStatus(value: string | null): value is MaterialStatus {
  return value === 'Active' || value === 'Inactive' || value === 'Archived'
}

/**
 * Scoped catalog material directory.
 *
 * `familyId`, `status` and `search` are the filters `GET /catalog/materials`
 * actually binds (alongside `materialDomainId` and pagination), so all three
 * are sent to the server: search is applied over the WHOLE catalogue before
 * paging, so a match on page 2 is reachable from page 1. There is NO
 * server-side `materialKind` filter on that route, so that one control filters
 * the loaded page — and its copy says so instead of implying the server did it.
 */
function MaterialsListPage() {
  const { has } = usePermission()
  const canManage = has('catalog.manage')
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [search, setSearch] = useState('')
  // The server binds `search` and filters `UPPER(NameAr)`/`UPPER(Code)` over the
  // whole catalogue BEFORE paging, so the term is sent trimmed; a blank term is
  // omitted entirely (the backend treats it as no filter, but omitting keeps
  // the wire honest). `DataTableServer`'s search input ALREADY debounces typing
  // (300ms), so `search` only changes once the term settles — a second debounce
  // here would double the latency and fire an intermediate (page 1, old term)
  // request. Page 1 is reset both eagerly in `handleSearchChange` and by the
  // settled-term effect below.
  const trimmedSearch = search.trim()
  const [familyId, setFamilyId] = useState<string | undefined>()
  const [materialKind, setMaterialKind] = useState<MaterialKind | undefined>()
  const [status, setStatus] = useState<MaterialStatus | undefined>()
  const [dialogMaterial, setDialogMaterial] = useState<Material | null | undefined>(undefined)
  /**
   * Catalog versions the server refused, per material id.
   *
   * An entry survives the recovery dialog being dismissed AND a later conflict
   * elsewhere in the same mounted list: a version the server already refused is
   * never put on the wire again. Only an authoritative list read that returns
   * the SAME material with a STRICTLY NEWER version removes it.
   */
  const [refusedEdits, setRefusedEdits] = useState<Readonly<Record<string, number>>>({})
  const refusedEditsRef = useRef<Readonly<Record<string, number>>>({})
  /**
   * Identity of the open editor. A reload captures it and may only close or
   * report on the editor it was started from: closing and reopening the same
   * material is a NEW editor with its own draft.
   */
  const editSessionRef = useRef(0)
  /** Latest reload only: an older delayed reload cannot own the loading state. */
  const editReloadTokenRef = useRef(0)
  const [isReloadingEdit, setIsReloadingEdit] = useState(false)
  const [editReloadFailed, setEditReloadFailed] = useState(false)
  const [statusTarget, setStatusTarget] = useState<Material | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Material | null>(null)

  const materialsQueryInput = useMemo<ListMaterialsQuery>(
    () => ({
      // Table controls are one-based AND so is the wire: the page crosses the
      // boundary unchanged. The `- 1` that used to live here put `page=0` on the
      // wire, which the backend answers with 400 REQUEST_VALIDATION_FAILED.
      page: currentPage,
      pageSize,
      ...(trimmedSearch === '' ? {} : { search: trimmedSearch }),
      ...(familyId === undefined ? {} : { familyId }),
      ...(status === undefined ? {} : { status }),
    }),
    [currentPage, familyId, pageSize, status, trimmedSearch],
  )
  const materialsQuery = useMaterialsQuery(materialsQueryInput)
  // Reference lists are read whole: the page size is the backend's maximum, so a
  // filter dropdown or the create form is not silently truncated at row 20.
  const familiesQuery = useMaterialFamiliesQuery({ pageSize: 100 })
  const unitsQuery = useUnitsOfMeasureQuery({ pageSize: 100 })
  const createMutation = useCreateMaterialMutation()
  const statusMutation = useSetMaterialStatusMutation()
  const submitFeedback = useSubmitFeedback()
  const { refetch: refetchMaterials } = materialsQuery

  /** Every editor open/close starts a new identity; delayed reloads from the
   *  previous one become inert (no close, no cleared refusal, no banner, no toast). */
  const beginEditSession = useCallback(() => {
    editSessionRef.current += 1
    editReloadTokenRef.current += 1
    setIsReloadingEdit(false)
    setEditReloadFailed(false)
  }, [])

  /** Records one refusal without dropping refusals already known for other rows. */
  const recordRefusedEdit = useCallback((materialId: string, catalogVersion: number) => {
    const previous = refusedEditsRef.current
    const next = {
      ...previous,
      [materialId]: Math.max(previous[materialId] ?? 0, catalogVersion),
    }
    refusedEditsRef.current = next
    setRefusedEdits(next)
  }, [])

  /**
   * Drops ONE refused row, and only the exact version that was verified or
   * saved. A newer refusal recorded for the same material in the meantime
   * (a higher version) survives; refusals for other materials are untouched.
   */
  const clearRefusedEdit = useCallback((materialId: string, expectedCatalogVersion: number) => {
    const previous = refusedEditsRef.current
    if (previous[materialId] !== expectedCatalogVersion) return
    const next = { ...previous }
    delete next[materialId]
    refusedEditsRef.current = next
    setRefusedEdits(next)
  }, [])

  /**
   * Authoritative verification after a refused material save: READ only, never
   * a resubmit.
   *
   * Only a list read that returns THIS material with a `catalogVersion`
   * STRICTLY newer than the refused one proves the captured row is obsolete.
   * The same version, an older one, or an absent row (filtered/paged out) proves
   * nothing: the refusal, the draft and the blocked save stay, and the failure
   * is reported in Arabic instead of claiming success.
   *
   * Every reload is bound to the editor session, the reload token and the exact
   * refused version it started from. A delayed completion after the editor was
   * closed/reopened, after a create was opened, or after a newer refusal
   * superseded this one changes nothing in the newer editor.
   */
  const reloadStaleMaterial = useCallback(async () => {
    const material = dialogMaterial
    const refusedVersion =
      material === null || material === undefined ? undefined : refusedEditsRef.current[material.id]
    // Nothing captured to verify against: this is NOT a successful recovery,
    // so it rejects (the conflict dialog keeps its retry) instead of resolving
    // into a close.
    if (material === null || material === undefined || refusedVersion === undefined) {
      throw new Error('MATERIAL_VERSION_NOT_VERIFIED')
    }

    const session = editSessionRef.current
    const token = editReloadTokenRef.current + 1
    editReloadTokenRef.current = token
    const isBoundToThisReload = () =>
      editSessionRef.current === session &&
      editReloadTokenRef.current === token &&
      refusedEditsRef.current[material.id] === refusedVersion

    setIsReloadingEdit(true)
    setEditReloadFailed(false)
    try {
      const result = await refetchMaterials()
      // Superseded while the read was in flight (editor closed/reopened — even
      // for this same material — a create opened, or a newer reload/refusal
      // took over): the completion is inert for the newer editor. It rejects
      // rather than resolves so no caller can mistake it for a recovery.
      if (!isBoundToThisReload()) {
        throw new Error('MATERIAL_RELOAD_SUPERSEDED')
      }
      const refreshed =
        result.isError || result.data === undefined
          ? undefined
          : result.data.items.find((item) => item.id === material.id)
      if (refreshed === undefined || refreshed.catalogVersion <= refusedVersion) {
        throw result.error ?? new Error('MATERIAL_VERSION_NOT_VERIFIED')
      }
      clearRefusedEdit(material.id, refusedVersion)
      setDialogMaterial(undefined)
      setEditReloadFailed(false)
      toast.info({
        title: 'حُدّثت القائمة من الخادم، وأُغلق نموذج التعديل القديم.',
        description: 'أعد فتح المادة من القائمة لتعديلها على النسخة الحالية.',
      })
    } catch (error: unknown) {
      if (isBoundToThisReload()) setEditReloadFailed(true)
      throw error
    } finally {
      if (editReloadTokenRef.current === token) setIsReloadingEdit(false)
    }
  }, [clearRefusedEdit, dialogMaterial, refetchMaterials])

  /**
   * A material update is the only write in this module that optimistic
   * concurrency can refuse: `expectedCatalogVersion` must be the version the
   * read served, and a stale echo is answered with 409
   * MATERIALS_CATALOG_VERSION_MISMATCH. The hook renders the neutral recovery
   * dialog and makes `submit` return `false` for that case, so the caller must
   * NOT raise its generic success/failure toast on a 409.
   */
  const materialUpdate = useMaterialUpdateWithConflict({
    onRecover: reloadStaleMaterial,
  })

  /**
   * The open form's captured version is one the server refused (or an older
   * one), so its save is a known-stale retry until an authoritative read serves
   * a newer version or the form is closed.
   */
  const dialogRefusedVersion = dialogMaterial == null ? undefined : refusedEdits[dialogMaterial.id]
  const isEditStale =
    dialogMaterial != null &&
    dialogRefusedVersion !== undefined &&
    dialogMaterial.catalogVersion <= dialogRefusedVersion

  // Every settled filter change narrows the SERVER list, so the next request
  // must start at page 1. The handlers reset eagerly; this is the same
  // `[settled term] -> setPage(1)` safety net the DataTableServer gallery demo
  // uses, so a term that settles while page 2+ is open cannot inherit the page.
  useEffect(() => {
    setPage(1)
  }, [trimmedSearch, familyId, status, setPage])

  const previousTrimmedSearch = useRef(trimmedSearch)
  // Returning to a blank term restores a query key React Query may still hold
  // fresh (master data's 5-minute staleTime): it renders from cache and asks the
  // server for nothing. Clearing the box means "show me the list again", so the
  // restored first page is refetched rather than trusted from cache.
  useEffect(() => {
    if (previousTrimmedSearch.current !== '' && trimmedSearch === '') {
      void refetchMaterials()
    }
    previousTrimmedSearch.current = trimmedSearch
  }, [refetchMaterials, trimmedSearch])

  const openCreate = useCallback(() => {
    beginEditSession()
    setDialogMaterial(null)
  }, [beginEditSession])
  const openEdit = useCallback(
    (material: Material) => {
      beginEditSession()
      setDialogMaterial(material)
    },
    [beginEditSession],
  )
  const closeDialog = useCallback(
    (open: boolean) => {
      if (!open) {
        beginEditSession()
        setDialogMaterial(undefined)
      }
    },
    [beginEditSession],
  )

  /**
   * Two bodies, not one "upsert": the create binds `familyId`, `baseUnitId` and
   * `code`; the update deliberately emits NONE of them and sends
   * `expectedCatalogVersion` instead.
   */
  const submitMaterial = useCallback(
    async (values: MaterialFormValues) => {
      const material = dialogMaterial ?? null
      // The captured version is KNOWN stale: never put it on the wire again.
      // The recovery reload is the only way to unblock this form.
      if (material !== null && isEditStale) return
      // Bound to THIS editor: if it was closed/reopened (another editor, a
      // create, or the same material again) while the write was in flight,
      // its completion must not toast over, close, or un-refuse the newer one.
      const session = editSessionRef.current
      const isCurrentSession = () => editSessionRef.current === session
      await submitFeedback(async () => {
        if (material === null) {
          await createMutation.mutateAsync(toCreateMaterialRequest(values))
          if (!isCurrentSession()) return
          toast.success({ title: 'تمت إضافة المادة.' })
          setDialogMaterial(undefined)
          return
        }

        const saved = await materialUpdate.submit({
          materialId: material.id,
          request: toUpdateMaterialRequest(values, material),
        })
        // `false` means a 409 is being answered by the recovery dialog; the
        // dialog IS the whole response, so no toast either way. The refused
        // version is remembered per material (max wins, other rows survive)
        // so it is never put on the wire again, whoever holds it now.
        if (!saved) {
          if (isCurrentSession()) setEditReloadFailed(false)
          recordRefusedEdit(material.id, material.catalogVersion)
          return
        }

        if (!isCurrentSession()) return
        clearRefusedEdit(material.id, material.catalogVersion)
        toast.success({ title: 'تم حفظ تعديلات المادة.' })
        setDialogMaterial(undefined)
      })
    },
    [
      clearRefusedEdit,
      createMutation,
      dialogMaterial,
      isEditStale,
      materialUpdate,
      recordRefusedEdit,
      submitFeedback,
    ],
  )

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setPage(1)
      setSearch(nextSearch)
    },
    [setPage],
  )

  const handleFamilyChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setFamilyId(value === null || value === 'all' ? undefined : value)
    },
    [setPage],
  )

  const handleMaterialKindChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setMaterialKind(isMaterialKind(value) ? value : undefined)
    },
    [setPage],
  )

  const handleStatusChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setStatus(isMaterialStatus(value) ? value : undefined)
    },
    [setPage],
  )

  /**
   * Activate/deactivate is one command with the other ordinal; ARCHIVE is a
   * separate, terminal direction that only Active or Inactive materials can
   * take. `Archived` is never a target here — there is no route out of it.
   */
  const confirmStatusChange = useCallback(async () => {
    if (statusTarget === null) return
    const nextStatus: Exclude<MaterialStatus, 'Archived'> =
      statusTarget.status === 'Active' ? 'Inactive' : 'Active'

    try {
      await statusMutation.mutateAsync({
        materialId: statusTarget.id,
        status: nextStatus,
        // The version of the row the operator is looking at. The command is
        // guarded by it; a stale row is 409 and stays as-is (no overwrite).
        expectedCatalogVersion: statusTarget.catalogVersion,
      })
    } catch (error: unknown) {
      // Report the refusal, then drop the captured row: its version is the
      // one the server may have just refused, so it must not be sent again.
      // The re-read gives the next attempt the server's current row.
      reportApiError(error)
      setStatusTarget(null)
      void refetchMaterials()
      return
    }

    toast.success({
      title:
        nextStatus === 'Inactive'
          ? 'تم تعطيل المادة مع الاحتفاظ بالمراجع السابقة.'
          : 'تم تنشيط المادة من جديد.',
    })
    setStatusTarget(null)
  }, [refetchMaterials, statusMutation, statusTarget])

  const confirmArchive = useCallback(async () => {
    if (archiveTarget === null) return

    try {
      await statusMutation.mutateAsync({
        materialId: archiveTarget.id,
        status: 'Archived',
        expectedCatalogVersion: archiveTarget.catalogVersion,
      })
    } catch (error: unknown) {
      // Same rule as the status toggle: never retry a token the server may
      // have refused; close and re-read before a new attempt.
      reportApiError(error)
      setArchiveTarget(null)
      void refetchMaterials()
      return
    }

    toast.success({ title: 'تمت أرشفة المادة نهائياً.' })
    setArchiveTarget(null)
  }, [archiveTarget, refetchMaterials, statusMutation])

  const familiesById = useMemo(
    () => new Map((familiesQuery.data?.items ?? []).map((family) => [family.id, family])),
    [familiesQuery.data],
  )
  /**
   * `GET /catalog/materials` binds `search`, `familyId`, `materialDomainId`,
   * `status` and pagination — but NOT `materialKind`. The kind select is the
   * only filter left here, applied to the SERVER page the user is looking at;
   * its trigger label says "ضمن الصفحة المعروضة" so the copy matches.
   */
  const rows = useMemo(() => {
    const loaded = materialsQuery.data?.items ?? []
    if (materialKind === undefined) return loaded
    return loaded.filter((material) => material.materialKind === materialKind)
  }, [materialKind, materialsQuery.data])

  const columns = useMemo(
    () =>
      materialColumnHelper.columns([
        materialColumnHelper.accessor('nameAr', {
          id: 'nameAr',
          header: 'اسم الصنف',
          cell: ({ getValue, row }) => (
            <MaterialDetailLink materialId={row.original.id}>{getValue()}</MaterialDetailLink>
          ),
        }),
        materialColumnHelper.accessor('code', {
          id: 'code',
          header: 'الرمز',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        materialColumnHelper.accessor('familyId', {
          id: 'family',
          header: 'العائلة',
          cell: ({ getValue }) => familiesById.get(getValue())?.name ?? '—',
        }),
        materialColumnHelper.accessor('baseUnitSymbol', {
          id: 'unit',
          header: 'وحدة القياس',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        materialColumnHelper.accessor('materialKind', {
          id: 'materialKind',
          header: 'نوع الصنف',
          cell: ({ getValue }) => MATERIAL_KIND_LABELS[getValue()],
        }),
        materialColumnHelper.accessor('trackingType', {
          id: 'trackingType',
          header: 'طريقة التتبع',
          cell: ({ getValue }) => TRACKING_TYPE_LABELS[getValue()],
        }),
        materialColumnHelper.accessor('requiresAssetNumber', {
          id: 'requiresAssetNumber',
          header: 'رقم الأصل',
          cell: ({ getValue }) => (getValue() ? 'مطلوب' : 'غير مطلوب'),
        }),
        materialColumnHelper.accessor('status', {
          id: 'status',
          header: 'الحالة',
          cell: ({ getValue }) => <MaterialStatusBadge status={getValue()} />,
        }),
        ...(canManage
          ? [
              materialColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => {
                  const material = row.original
                  const isActive = material.status === 'Active'
                  return (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`تعديل ${material.nameAr}`}
                        onClick={() => openEdit(material)}
                      >
                        <IconEdit aria-hidden />
                      </Button>
                      {/* Archived is terminal server-side, so an archived row
                          offers NO way back out — not even a disabled one. */}
                      {material.status === 'Archived' ? null : (
                        <>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${isActive ? 'تعطيل' : 'تنشيط'} ${material.nameAr}`}
                            onClick={() => setStatusTarget(material)}
                          >
                            {isActive ? <IconUserOff aria-hidden /> : <IconCheck aria-hidden />}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`أرشفة ${material.nameAr}`}
                            onClick={() => setArchiveTarget(material)}
                          >
                            <IconArchive aria-hidden />
                          </Button>
                        </>
                      )}
                    </div>
                  )
                },
              }),
            ]
          : []),
      ]),
    [canManage, familiesById, openEdit],
  )

  const page = materialsQuery.data
  const totalCount = page?.totalItems
  const totalPages = Math.max(page?.totalPages ?? 1, 1)
  const isStatusTargetActive = statusTarget?.status === 'Active'

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="الأصناف"
        subtitle="دليل الأصناف المركزي ضمن نطاق العمل الحالي، للاطلاع على بيانات التتبع المعتمدة والتصفية بالحالة."
        toolbar={
          <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-3">
            <FilterSelect
              label="العائلة"
              triggerLabel="تصفية حسب العائلة"
              value={familyId ?? 'all'}
              onValueChange={handleFamilyChange}
            >
              <SelectItem value="all">كل العائلات</SelectItem>
              {(familiesQuery.data?.items ?? []).map((family) => (
                <SelectItem key={family.id} value={family.id}>
                  {family.name}
                </SelectItem>
              ))}
            </FilterSelect>
            <FilterSelect
              label="النوع"
              triggerLabel="تصفية حسب نوع الصنف ضمن الصفحة المعروضة"
              value={materialKind ?? 'all'}
              onValueChange={handleMaterialKindChange}
            >
              <SelectItem value="all">كل الأنواع</SelectItem>
              {MATERIAL_KIND_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </FilterSelect>
            <FilterSelect
              label="الحالة"
              triggerLabel="تصفية حسب حالة الصنف"
              value={status ?? 'all'}
              onValueChange={handleStatusChange}
            >
              <SelectItem value="all">كل الحالات</SelectItem>
              <SelectItem value="Active">نشط</SelectItem>
              <SelectItem value="Inactive">غير نشط</SelectItem>
              <SelectItem value="Archived">مؤرشف</SelectItem>
            </FilterSelect>
            {canManage ? (
              <Button type="button" onClick={openCreate}>
                <IconPlus aria-hidden data-icon="inline-start" />
                إضافة مادة
              </Button>
            ) : null}
          </div>
        }
      />

      <ContentCard
        title="قائمة الأصناف"
        description="التصفية بالعائلة والحالة والبحث والتنقل بين الصفحات ينفّذها الخادم، أما التصفية بالنوع فتُطبّق على الصفحة المعروضة."
      >
        <DataTableServer
          columns={columns}
          data={pageRows(
            materialsQuery.data === undefined ? undefined : { items: rows },
            materialsQuery.isError,
          )}
          isLoading={materialsQuery.isLoading}
          isFetching={materialsQuery.isFetching}
          isError={materialsQuery.isError}
          onRetry={() => void materialsQuery.refetch()}
          errorTitle="تعذّر تحميل الأصناف"
          errorMessage="تعذّر جلب قائمة الأصناف. حاول مرة أخرى."
          emptyTitle="لا توجد أصناف"
          emptyDescription="لم يتم العثور على أصناف تطابق معايير التصفية الحالية."
          page={currentPage}
          pageSize={pageSize}
          totalCount={totalCount}
          totalPages={totalPages}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          searchPlaceholder="ابحث في كل الصفحات بالاسم أو الرمز..."
        />
      </ContentCard>
      <MaterialFormDialog
        open={dialogMaterial !== undefined}
        material={dialogMaterial ?? null}
        families={familiesQuery.data?.items ?? []}
        units={unitsQuery.data?.items ?? []}
        isReferencesLoading={familiesQuery.isLoading || unitsQuery.isLoading}
        isReferencesError={familiesQuery.isError || unitsQuery.isError}
        isPending={createMutation.isPending || materialUpdate.isPending}
        staleConflict={
          isEditStale
            ? {
                isReloading: isReloadingEdit,
                reloadFailed: editReloadFailed,
                onReload: () => void reloadStaleMaterial().catch(() => undefined),
              }
            : undefined
        }
        onOpenChange={closeDialog}
        onSubmit={submitMaterial}
      />
      {materialUpdate.dialog}
      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => !open && setStatusTarget(null)}
        title={isStatusTargetActive ? 'تعطيل مادة' : 'تنشيط مادة'}
        message={
          isStatusTargetActive
            ? 'سيبقى اسم المادة ظاهراً في السندات والسجلات السابقة، لكنه لن يكون متاحاً للاختيار في العمليات الجديدة.'
            : 'ستصبح المادة متاحة مرة أخرى للاختيار في العمليات الجديدة.'
        }
        confirmLabel={isStatusTargetActive ? 'تعطيل المادة' : 'تنشيط المادة'}
        variant={isStatusTargetActive ? 'destructive' : 'confirm'}
        busy={statusMutation.isPending}
        onConfirm={() => void confirmStatusChange()}
      />
      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(open) => !open && setArchiveTarget(null)}
        title="أرشفة مادة"
        message="الأرشفة نهائية ولا يمكن التراجع عنها. لن تعود المادة نشطةً أو قابلة للاختيار في أي سند جديد بعد الأرشفة، وتبقى ظاهرة في السجلات السابقة فقط؛ ولا يعرض النظام أي طريقة للخروج من حالة الأرشيف."
        confirmLabel="أرشفة نهائية"
        variant="destructive"
        busy={statusMutation.isPending}
        onConfirm={() => void confirmArchive()}
      />
    </div>
  )
}

function MaterialDetailLink({
  children,
  materialId,
}: {
  children: React.ReactNode
  materialId: string
}) {
  const inRouter = useInRouterContext()
  const path = ROUTE_PATHS.catalogMaterialDetail.replace(':materialId', materialId)
  const className =
    'font-semibold text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

  if (inRouter) {
    return (
      <Link to={path} className={className}>
        {children}
      </Link>
    )
  }

  return (
    <a href={path} className={className}>
      {children}
    </a>
  )
}

function FilterSelect({
  children,
  label,
  onValueChange,
  triggerLabel,
  value,
}: {
  children: React.ReactNode
  label: string
  onValueChange: (value: string | null) => void
  triggerLabel: string
  value: string
}) {
  return (
    <div className="flex min-w-36 flex-col gap-2">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger aria-label={triggerLabel}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
    </div>
  )
}

export default MaterialsListPage
