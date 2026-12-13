import { IconCheck, IconEdit, IconPlus, IconUserOff } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { EmployeeFormDialog } from '@/modules/organization/components/employee-form-dialog'
import {
  useCreateEmployeeMutation,
  useDepartEmployeeMutation,
  useReturnEmployeeMutation,
  useSetEmployeeStatusMutation,
  useUpdateEmployeeMutation,
} from '@/modules/organization/hooks/use-employee-mutations'
import {
  useEmployeesQuery,
  useOrganizationalUnitsQuery,
  useSitesQuery,
} from '@/modules/organization/hooks/use-organization-queries'
import type {
  EmployeeSortField,
  ListEmployeesQuery,
  SortDirection,
} from '@/modules/organization/types/organization.types'
import {
  toCreateEmployeeRequest,
  toUpdateEmployeeRequest,
  type EmployeeFormValues,
} from '@/modules/organization/schemas/employee.schemas'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { OrganizationPageShell } from '@/modules/organization/components/organization-page-shell'
import { ContentCard } from '@/shared/layout/content-card'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { toast } from '@/shared/ui/toast-manager'
import { pageRows } from '@/shared/utils/table-data'
import type { Employee, RecordStatus } from '@/modules/organization/types/organization.types'

const employeeColumnHelper = createColumnHelper<typeof dataTableFeatures, Employee>()

/**
 * The sites/org-units lookups below are reference lists, not the employee
 * directory: they supply names for the site filter (and for the site pinned by
 * a Site/Warehouse scope) and let a flat `orgUnitId` be shown as a name. The
 * backend caps `pageSize` at 100 (`MAX_WIRE_PAGE_SIZE`), so these ask for the
 * maximum one page can hold and the screen admits it with
 * `ReferenceLimitNote` when the directory is longer than that — the unit
 * column would otherwise fall back to `—` past row 100 without saying why.
 */
const REFERENCE_PAGE = { page: 1, pageSize: MAX_WIRE_PAGE_SIZE } as const

/** The only sort field the `GET /employees` allowlist accepts. */
const EMPLOYEE_SORT_FIELD: EmployeeSortField = 'FullName'

const CLEAR_FILTERS_LABEL = 'مسح جميع المرشحات'

function isSortDirection(value: string | null): value is SortDirection {
  return value === 'Ascending' || value === 'Descending'
}

function isRecordStatus(value: string | null): value is RecordStatus {
  return value === 'Active' || value === 'Inactive'
}

/**
 * Scoped employee directory.
 *
 * The employee projection carries a FLAT `orgUnitId` and no nested `orgUnit` or
 * `site` reference objects, so this screen joins the organizational-unit name
 * from the org-units list. It deliberately renders NO site column: the API now
 * filters by `siteId` (through Employee → OrgUnit.SiteId, intersected with the
 * caller's allowed OU scope), but an employee record cannot supply a site name.
 * Joining unit → site would only hold for a complete unit list, so the column
 * stays out rather than being faked. The site filter above sends the real wire
 * key; for a Site/Warehouse session that key is pinned by the server-owned scope.
 */
function EmployeesListPage() {
  const navigate = useNavigate()
  const { has } = usePermission()
  const { activeScope } = useActiveScopeContext()
  const canManage = has('organization.manage')
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [search, setSearch] = useState('')
  const [siteId, setSiteId] = useState<string | undefined>()
  const [orgUnitId, setOrgUnitId] = useState<string | undefined>()
  const [status, setStatus] = useState<RecordStatus | undefined>()
  const [sortDirection, setSortDirection] = useState<SortDirection>('Ascending')
  const [dialogEmployee, setDialogEmployee] = useState<Employee | null | undefined>(undefined)
  const [statusTarget, setStatusTarget] = useState<Employee | null>(null)
  const [lifecycleTarget, setLifecycleTarget] = useState<Employee | null>(null)

  const sitesQuery = useSitesQuery({ ...REFERENCE_PAGE, status: 'Active' })

  /**
   * The scope is server-assigned. While the session is unhydrated `activeScope` is undefined, so
   * a single site coming back from `GET /sites` must NOT be pinned: that would silently narrow an
   * Enterprise caller's directory before its scope is known. The site filter shows a loading
   * placeholder until the scope resolves. Once resolved, a Site/Warehouse session is pinned to
   * ONE site (`GET /sites` is itself scope-enforced, so the single site its scoped query returns
   * is the bound one); a Site scope additionally carries that id, and a mismatch or zero/multiple
   * sites is ambiguous and sends NOTHING. The backend stays the final authority on visibility.
   */
  const isScopeResolved = activeScope !== undefined
  const isFixedSiteScope = activeScope !== undefined && activeScope.scopeType !== 'Enterprise'
  const boundSite = useMemo(() => {
    if (!isFixedSiteScope || activeScope === undefined) return undefined
    const scopedSites = sitesQuery.data?.items ?? []
    if (scopedSites.length !== 1) return undefined
    const candidate = scopedSites[0]
    if (candidate === undefined) return undefined
    if (activeScope.scopeType === 'Site' && activeScope.scopeId !== candidate.id) return undefined
    return candidate
  }, [activeScope, isFixedSiteScope, sitesQuery.data])
  const effectiveSiteId = !isScopeResolved ? undefined : isFixedSiteScope ? boundSite?.id : siteId

  const employeesQueryInput = useMemo<ListEmployeesQuery>(
    () => ({
      // One-based controls, one-based wire: the page crosses unchanged. The
      // comment that used to sit here claimed "the v1 API is 0-based"; it is
      // not. `PaginationQueryParameters.Page` is `[Range(1, 21474836)]` with
      // default 1, so subtracting one sent `page=0` and the backend answered
      // 400 REQUEST_VALIDATION_FAILED.
      page: currentPage,
      pageSize,
      sortBy: EMPLOYEE_SORT_FIELD,
      sortDirection,
      ...(search === '' ? {} : { search }),
      ...(effectiveSiteId === undefined ? {} : { siteId: effectiveSiteId }),
      ...(orgUnitId === undefined ? {} : { orgUnitId }),
      ...(status === undefined ? {} : { status }),
    }),
    [currentPage, effectiveSiteId, orgUnitId, pageSize, search, sortDirection, status],
  )
  const employeesQuery = useEmployeesQuery(employeesQueryInput)
  const unitsQuery = useOrganizationalUnitsQuery({
    ...REFERENCE_PAGE,
    ...(effectiveSiteId === undefined ? {} : { siteId: effectiveSiteId }),
  })
  const createMutation = useCreateEmployeeMutation()
  const updateMutation = useUpdateEmployeeMutation()
  const statusMutation = useSetEmployeeStatusMutation()
  const departMutation = useDepartEmployeeMutation()
  const returnMutation = useReturnEmployeeMutation()
  const submitFeedback = useSubmitFeedback()

  // `orgUnitId` is flat on the wire; the label is joined from the units list.
  const orgUnitNameById = useMemo(
    () => new Map((unitsQuery.data?.items ?? []).map((unit) => [unit.id, unit.name])),
    [unitsQuery.data],
  )

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setPage(1)
      setSearch(nextSearch)
    },
    [setPage],
  )

  const handleSiteChange = useCallback(
    (value: string | null) => {
      setPage(1)
      const nextSiteId = value === null || value === 'all' ? undefined : value
      setSiteId(nextSiteId)
      // An org unit belongs to one site: clearing the site also clears a unit
      // chosen from another site so the two filters cannot contradict.
      setOrgUnitId(undefined)
    },
    [setPage],
  )

  const handleOrgUnitChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setOrgUnitId(value === null || value === 'all' ? undefined : value)
    },
    [setPage],
  )

  const handleStatusChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setStatus(isRecordStatus(value) ? value : undefined)
    },
    [setPage],
  )

  const handleSortChange = useCallback(
    (value: string | null) => {
      if (!isSortDirection(value)) return
      setPage(1)
      setSortDirection(value)
    },
    [setPage],
  )

  const hasActiveFilters =
    search !== '' ||
    siteId !== undefined ||
    orgUnitId !== undefined ||
    status !== undefined ||
    sortDirection !== 'Ascending'

  const handleClearFilters = useCallback(() => {
    setPage(1)
    setSearch('')
    setSiteId(undefined)
    setOrgUnitId(undefined)
    setStatus(undefined)
    setSortDirection('Ascending')
  }, [setPage])

  const openCreate = useCallback(() => setDialogEmployee(null), [])
  const openEdit = useCallback((employee: Employee) => setDialogEmployee(employee), [])
  const openDetail = useCallback(
    (employeeId: string) =>
      navigate(ROUTE_PATHS.organizationEmployeeDetail.replace(':employeeId', employeeId)),
    [navigate],
  )
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogEmployee(undefined)
  }, [])

  /**
   * Activation is the SAME route as deactivation with the other ordinal, so the
   * one command serves both directions and the copy is chosen from the status the
   * row actually carries. There is no delete in this module: suspending an
   * employee record is the only removal mechanism it has, and reactivating is
   * the way back.
   *
   * `submitFeedback` is what turns a rejected write into one Arabic toast — the
   * confirm dialog stays open, because nothing about the row is known to have
   * changed.
   */
  const confirmStatusChange = useCallback(async () => {
    if (statusTarget === null) return
    const nextStatus: RecordStatus = statusTarget.status === 'Active' ? 'Inactive' : 'Active'

    try {
      await submitFeedback(async () => {
        await statusMutation.mutateAsync({
          employeeId: statusTarget.id,
          status: nextStatus,
        })
      })
    } catch {
      return
    }

    toast.success({
      title:
        nextStatus === 'Inactive'
          ? 'تم تعطيل الموظف مع الاحتفاظ بالمراجع السابقة.'
          : 'تم تنشيط الموظف من جديد.',
    })
    setStatusTarget(null)
  }, [statusMutation, statusTarget, submitFeedback])

  /**
   * Departure/return are dedicated server operations that also suspend or reactivate the
   * linked account atomically. The client never sends the 0/1 status ordinal for these.
   */
  const confirmLifecycleChange = useCallback(async () => {
    if (lifecycleTarget === null) return
    const isDepart = lifecycleTarget.status === 'Active'

    try {
      await submitFeedback(async () => {
        if (isDepart) {
          await departMutation.mutateAsync(lifecycleTarget.id)
          toast.success({ title: 'تم إنهاء خدمة الموظف وإيقاف حسابه المرتبط.' })
        } else {
          await returnMutation.mutateAsync(lifecycleTarget.id)
          toast.success({ title: 'تمت إعادة الموظف وتنشيط حسابه المرتبط.' })
        }
      })
      setLifecycleTarget(null)
    } catch {
      // Feedback already rendered in Arabic; keep the dialog open with authoritative state.
    }
  }, [departMutation, lifecycleTarget, returnMutation, submitFeedback])

  const submitForm = useCallback(
    async (values: EmployeeFormValues) => {
      const employee = dialogEmployee ?? null
      await submitFeedback(async () => {
        if (employee === null) {
          // `createEmployee` answers `{ id }`.
          await createMutation.mutateAsync(toCreateEmployeeRequest(values))
          toast.success({ title: 'تمت إضافة الموظف.' })
        } else {
          // `updateEmployee` answers with an EMPTY body.
          await updateMutation.mutateAsync({
            employeeId: employee.id,
            request: toUpdateEmployeeRequest(values),
          })
          toast.success({ title: 'تم حفظ تعديلات الموظف.' })
        }
        setDialogEmployee(undefined)
      })
    },
    [createMutation, dialogEmployee, submitFeedback, updateMutation],
  )

  const columns = useMemo(
    () =>
      employeeColumnHelper.columns([
        employeeColumnHelper.accessor('fullName', {
          id: 'fullName',
          header: 'اسم الموظف',
          cell: (info) => (
            <button
              type="button"
              className="font-semibold text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => openDetail(info.row.original.id)}
            >
              {info.getValue()}
            </button>
          ),
        }),
        employeeColumnHelper.accessor('employeeNumber', {
          id: 'employeeNumber',
          header: 'الرقم الوظيفي',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        employeeColumnHelper.accessor('jobTitle', {
          id: 'jobTitle',
          header: 'المسمى الوظيفي',
          cell: (info) => info.getValue() ?? '—',
        }),
        employeeColumnHelper.accessor('email', {
          id: 'email',
          header: 'البريد الإلكتروني',
          cell: (info) => (info.getValue() ? <span dir="ltr">{info.getValue()}</span> : '—'),
        }),
        employeeColumnHelper.accessor('phone', {
          id: 'phone',
          header: 'رقم الهاتف المحمول',
          cell: (info) => <span dir="ltr">{info.getValue()}</span>,
        }),
        employeeColumnHelper.accessor(
          (employee) => orgUnitNameById.get(employee.orgUnitId) ?? '—',
          { id: 'orgUnit', header: 'الوحدة التنظيمية' },
        ),
        employeeColumnHelper.accessor('status', {
          id: 'status',
          header: 'الحالة',
          cell: (info) => <StatusBadge entity="record" status={info.getValue()} />,
        }),
        ...(canManage
          ? [
              employeeColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => {
                  const isActive = row.original.status === 'Active'
                  return (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`تعديل ${row.original.fullName}`}
                        onClick={() => openEdit(row.original)}
                      >
                        <IconEdit aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${isActive ? 'تعطيل' : 'تنشيط'} ${row.original.fullName}`}
                        onClick={() => setStatusTarget(row.original)}
                      >
                        {isActive ? <IconUserOff aria-hidden /> : <IconCheck aria-hidden />}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`${isActive ? 'إنهاء خدمة' : 'إعادة'} ${row.original.fullName}`}
                        onClick={() => setLifecycleTarget(row.original)}
                      >
                        {isActive ? 'إنهاء الخدمة' : 'إعادة'}
                      </Button>
                    </div>
                  )
                },
              }),
            ]
          : []),
      ]),
    [canManage, openDetail, openEdit, orgUnitNameById],
  )

  const page = employeesQuery.data
  const isStatusTargetActive = statusTarget?.status === 'Active'

  return (
    <OrganizationPageShell
      titleAr="الموظفون"
      subtitle="دليل الموظفين ضمن نطاق العمل الحالي."
      actions={
        <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-2 xl:grid-cols-6">
          <div className="flex min-w-44 flex-col gap-2">
            <span className="text-sm font-medium text-foreground">الموقع</span>
            {!isScopeResolved ? (
              // No scope yet: never infer a site from the pre-hydration /sites response.
              // The filter is disabled with an explicit "resolving scope" placeholder.
              <Select disabled>
                <SelectTrigger aria-label="تصفية حسب الموقع" disabled>
                  <SelectValue>جارٍ تحديد النطاق</SelectValue>
                </SelectTrigger>
                <SelectContent />
              </Select>
            ) : isFixedSiteScope ? (
              // The bound site comes from the server-owned scope, never from a
              // dropdown: a Site/Warehouse user cannot browse another site.
              <Select value={boundSite?.id} disabled>
                <SelectTrigger aria-label="الموقع الملزم للنطاق" disabled>
                  <SelectValue>{boundSite?.name ?? 'تعذّر تحديد الموقع الملزم'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {boundSite ? (
                    <SelectItem value={boundSite.id}>{boundSite.name}</SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            ) : (
              <Select value={siteId ?? 'all'} onValueChange={handleSiteChange}>
                <SelectTrigger aria-label="تصفية حسب الموقع">
                  <SelectValue>{siteId === undefined ? 'كل المواقع' : undefined}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">كل المواقع</SelectItem>
                  {sitesQuery.data?.items.map((site) => (
                    <SelectItem key={site.id} value={site.id}>
                      {site.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="flex min-w-44 flex-col gap-2">
            <span className="text-sm font-medium text-foreground">الوحدة التنظيمية</span>
            <Select value={orgUnitId ?? 'all'} onValueChange={handleOrgUnitChange}>
              <SelectTrigger aria-label="تصفية حسب الوحدة التنظيمية">
                <SelectValue>{orgUnitId === undefined ? 'كل الوحدات' : undefined}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الوحدات</SelectItem>
                {unitsQuery.data?.items.map((unit) => (
                  <SelectItem key={unit.id} value={unit.id}>
                    {unit.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex min-w-36 flex-col gap-2">
            <span className="text-sm font-medium text-foreground">الحالة</span>
            <Select value={status ?? 'all'} onValueChange={handleStatusChange}>
              <SelectTrigger aria-label="تصفية حسب حالة الموظف">
                <SelectValue>
                  {status === undefined ? 'كل الحالات' : status === 'Active' ? 'نشط' : 'غير نشط'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">كل الحالات</SelectItem>
                <SelectItem value="Active">نشط</SelectItem>
                <SelectItem value="Inactive">غير نشط</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex min-w-44 flex-col gap-2">
            <span className="text-sm font-medium text-foreground">الترتيب</span>
            <Select value={sortDirection} onValueChange={handleSortChange}>
              <SelectTrigger aria-label="ترتيب الموظفين">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Ascending">الاسم (تصاعدي)</SelectItem>
                <SelectItem value="Descending">الاسم (تنازلي)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            variant="outline"
            className="self-end"
            aria-label={CLEAR_FILTERS_LABEL}
            disabled={!hasActiveFilters}
            onClick={handleClearFilters}
          >
            {CLEAR_FILTERS_LABEL}
          </Button>
          {canManage ? (
            <Button type="button" className="self-end" onClick={openCreate}>
              <IconPlus aria-hidden data-icon="inline-start" />
              إضافة موظف
            </Button>
          ) : null}
        </div>
      }
    >
      <ContentCard
        title="قائمة الموظفين"
        description="ابحث بالاسم أو الرقم الوظيفي، وصفِّ حسب الموقع أو الوحدة التنظيمية أو الحالة، ورتّب بالاسم، ثم تنقّل بين صفحات الخادم."
      >
        <DataTableServer
          columns={columns}
          data={pageRows(page, employeesQuery.isError)}
          isLoading={employeesQuery.isLoading}
          isFetching={employeesQuery.isFetching}
          isError={employeesQuery.isError}
          onRetry={() => void employeesQuery.refetch()}
          errorTitle="تعذّر تحميل الموظفين"
          errorMessage="تعذّر جلب قائمة الموظفين. حاول مرة أخرى."
          emptyTitle={hasActiveFilters ? 'لا توجد نتائج' : 'لا يوجد موظفون'}
          emptyDescription={
            hasActiveFilters
              ? 'لم يتم العثور على موظفين يطابقون المرشّحات الحالية.'
              : 'لا يوجد موظفون ضمن نطاق العمل الحالي.'
          }
          emptyAction={
            hasActiveFilters ? (
              <Button type="button" variant="outline" size="sm" onClick={handleClearFilters}>
                {CLEAR_FILTERS_LABEL}
              </Button>
            ) : undefined
          }
          page={currentPage}
          pageSize={pageSize}
          totalCount={page?.totalItems}
          totalPages={Math.max(page?.totalPages ?? 1, 1)}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          searchPlaceholder="ابحث بالاسم أو الرقم الوظيفي..."
        />
        <ReferenceLimitNote
          loadedCount={unitsQuery.data?.items.length}
          totalCount={unitsQuery.data?.totalItems}
          hint="وحدات إضافية قد لا تظهر في عمود الوحدة التنظيمية أو في مرشّح الوحدة."
        />
      </ContentCard>
      <EmployeeFormDialog
        employee={dialogEmployee ?? null}
        open={dialogEmployee !== undefined}
        isPending={createMutation.isPending || updateMutation.isPending}
        onOpenChange={closeDialog}
        onSubmit={submitForm}
      />
      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => !open && setStatusTarget(null)}
        title={isStatusTargetActive ? 'تعطيل موظف' : 'تنشيط موظف'}
        message={
          isStatusTargetActive
            ? 'سيبقى اسم الموظف ظاهراً في السندات والعهد السابقة، لكنه لن يكون متاحاً للاختيار في العمليات الجديدة.'
            : 'سيصبح اسم الموظف متاحاً مرة أخرى للاختيار في العمليات الجديدة.'
        }
        confirmLabel={isStatusTargetActive ? 'تعطيل الموظف' : 'تنشيط الموظف'}
        variant={isStatusTargetActive ? 'destructive' : 'confirm'}
        busy={statusMutation.isPending}
        onConfirm={() => void confirmStatusChange()}
      />
      <ConfirmDialog
        open={lifecycleTarget !== null}
        onOpenChange={(open) => {
          if (!open) setLifecycleTarget(null)
        }}
        title={lifecycleTarget?.status === 'Active' ? 'إنهاء خدمة الموظف' : 'إعادة الموظف'}
        message={
          lifecycleTarget?.status === 'Active'
            ? 'سيُعطَّل الموظف ويُوقف حسابه المرتبط، مع الحفاظ على جميع المراجع والسجلات السابقة.'
            : 'سيُعاد تنشيط الموظف وحسابه المرتبط، مع الإبقاء على نفس السجلات والربط.'
        }
        confirmLabel={lifecycleTarget?.status === 'Active' ? 'إنهاء الخدمة' : 'إعادة الموظف'}
        variant={lifecycleTarget?.status === 'Active' ? 'destructive' : 'confirm'}
        busy={departMutation.isPending || returnMutation.isPending}
        onConfirm={() => void confirmLifecycleChange()}
      />
    </OrganizationPageShell>
  )
}

export default EmployeesListPage
