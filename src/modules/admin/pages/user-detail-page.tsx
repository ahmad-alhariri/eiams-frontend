import { zodResolver } from '@hookform/resolvers/zod'
import { useQueryClient } from '@tanstack/react-query'
import { IconArrowRight, IconEdit } from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useNavigate, useParams } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import {
  useAssignmentScopeLabel,
  useAssignmentScopeSelector,
} from '@/modules/admin/hooks/use-assignment-scope-selector'
import { UserFormDialog } from '@/modules/admin/components/user-form-dialog'
import {
  UserRoleScopeEditor,
  type RoleOption,
} from '@/modules/admin/components/user-role-scopes-editor'
import { userDisplayName } from '@/modules/admin/types/user.types'
import { useActiveScopeContext } from '@/modules/auth/hooks/use-active-scope-context'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import {
  useLinkUserToEmployeeMutation,
  useReplaceUserRoleScopeMutation,
  useUnlinkUserFromEmployeeMutation,
  useUpdateUserMutation,
} from '@/modules/admin/hooks/use-admin-mutations'
import {
  organizationQueryKeys,
  useEmployeeQuery,
} from '@/modules/organization/hooks/use-organization-queries'
import { organizationService } from '@/modules/organization/services/organization.service'
import type {
  Employee,
  ListEmployeesQuery,
} from '@/modules/organization/types/organization.api-types'
import {
  useRolesQuery,
  useUserQuery,
  useUserRoleScopeQuery,
} from '@/modules/admin/hooks/use-admin-queries'
import {
  toReplaceUserRoleScopeRequest,
  toUserRoleScopeFormValues,
  userRoleScopeSchema,
  type UserRoleScopeFormValues,
} from '@/modules/admin/schemas/user-role-scopes.schemas'
import { toUpdateUserRequest, type UserFormValues } from '@/modules/admin/schemas/user.schemas'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { setFormServerErrors } from '@/shared/forms/server-errors'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { ContentCard } from '@/shared/layout/content-card'
import { DetailField } from '@/shared/layout/detail-field'
import { PageHeader } from '@/shared/layout/page-header'
import { normalizeApiError } from '@/shared/services/api-error'
import { MASTER_DATA_STALE_TIME } from '@/shared/services/query.client'
import { AsyncSelect, type AsyncSelectOption } from '@/shared/ui/async-select'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog'
import { toast } from '@/shared/ui/toast-manager'
import { formatDateTime, formatUuid } from '@/shared/utils/format'

/**
 * Entity-specific guidance for the metadata edit only: the account's own
 * version moved on, so re-reading THIS user is the recovery. Kept local to the
 * page — the shared conflict wording and normalization table are untouched.
 */
const USER_METADATA_CONFLICT_GUIDANCE_AR =
  'تغيّرت بيانات هذا المستخدم على الخادم. أعد تحميل تفاصيل المستخدم ثم أعد التعديل.'

/**
 * The user's sole role-and-scope assignment (D-SRS-01).
 *
 * The form holds the assignment's own `rowVersion` — read from the assignment,
 * not the user summary, because the two counters move independently — and submits
 * it as `expectedRowVersion` so a concurrent reassignment is refused rather than
 * overwritten. A user with no assignment yet submits 0, which is the version the
 * backend expects for that first write.
 */
function UserDetailPage() {
  const { userId } = useParams<{ userId: string }>()
  const navigate = useNavigate()
  const { has } = usePermission()
  const canManage = has('admin.user.manage')
  // Employee link/unlink is an organization write: the backend declares and
  // re-checks ONLY employees.manage (= organization.manage) at the employee's
  // Site scope for both link and unlink — admin.user.manage is not required.
  // This is visibility only; it never replaces that check. Screen access
  // itself remains governed by admin.user.view on the route.
  const canManageOrganization = has('organization.manage')
  const canViewRoleCatalog = has('admin.role.view')
  const canSelectRoles = canManage && canViewRoleCatalog

  const userQuery = useUserQuery(userId)
  // The assignment read requires admin.role.view on the backend, while this
  // route needs only admin.user.view — so viewers without that permission
  // never fire it (its 403 must not blank the profile they can see).
  const roleScopeQuery = useUserRoleScopeQuery(userId, canViewRoleCatalog)
  const rolesQuery = useRolesQuery(canSelectRoles)
  const replaceMutation = useReplaceUserRoleScopeMutation()
  const updateMutation = useUpdateUserMutation()
  const linkMutation = useLinkUserToEmployeeMutation()
  const unlinkMutation = useUnlinkUserFromEmployeeMutation()
  const submitFeedback = useSubmitFeedback()

  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [linkDialogOpen, setLinkDialogOpen] = useState(false)
  const [selectedEmployeeId, setSelectedEmployeeId] = useState('')
  // The resolved option is kept beside the id so the chosen employee stays
  // readable even when a later search page no longer contains them.
  const [selectedEmployeeOption, setSelectedEmployeeOption] =
    useState<AsyncSelectOption<Employee> | null>(null)
  const [unlinkDialogOpen, setUnlinkDialogOpen] = useState(false)

  const linkedEmployeeId = userQuery.data?.employeeId ?? null
  const employeeQuery = useEmployeeQuery(linkedEmployeeId ?? undefined)
  const employeeScope = useActiveScopeContext().activeScopeCacheKey
  const queryClient = useQueryClient()
  // Active employees are the only valid link targets; the server enforces scope and LDR-04.
  // The picker searches server-side (AsyncSelect owns the debounce) instead of
  // loading a fixed first page, so an employee beyond the first 100 rows is
  // still linkable. `fetchQuery` under the organization module's own key keeps
  // the results in the shared employees cache.
  const loadEmployeeOptions = useCallback(
    async (search: string): Promise<AsyncSelectOption<Employee>[]> => {
      if (employeeScope === undefined) return []
      const query: ListEmployeesQuery = {
        page: 1,
        pageSize: 20,
        status: 'Active',
        search: search.trim(),
      }
      const page = await queryClient.fetchQuery({
        queryKey: organizationQueryKeys.employees(employeeScope, query),
        queryFn: ({ signal }) => organizationService.listEmployees(query, { signal }),
        staleTime: MASTER_DATA_STALE_TIME,
      })
      return page.items
        .filter((employee) => employee.status === 'Active')
        .map((employee) => ({
          value: employee.id,
          label: employee.fullName,
          payload: employee,
        }))
    },
    [employeeScope, queryClient],
  )

  // Rendering-only gate (organization.manage is checked where the button is
  // rendered; admin.user.manage is not part of this write). The backend
  // remains authoritative: it also requires the employee to be Inactive and
  // the account to be Suspended when the write arrives.
  const canOfferUnlink =
    linkedEmployeeId !== null &&
    userQuery.data?.status === 'Suspended' &&
    employeeQuery.data?.status === 'Inactive'
  const form = useForm<UserRoleScopeFormValues>({
    resolver: zodResolver(userRoleScopeSchema),
    defaultValues: {
      assignment: { roleId: '', scopeType: 'Enterprise', scopeId: '' },
      expectedRowVersion: 0,
    },
  })

  const assignment = roleScopeQuery.data ?? null

  // The picker follows the FORM's scope type, not the served one: the administrator
  // may have switched to Site before choosing a target, and the loader must offer
  // sites for that choice rather than the assignment's previous scope type.
  const formScopeType = useWatch({ control: form.control, name: 'assignment.scopeType' })
  const scopeType = formScopeType ?? assignment?.scopeType ?? 'Enterprise'
  const scopeSelector = useAssignmentScopeSelector(scopeType)
  const scopeLabelAr = useAssignmentScopeLabel(
    assignment?.scopeType ?? 'Enterprise',
    assignment?.scopeId ?? null,
  )

  useEffect(() => {
    if (userQuery.data === undefined || roleScopeQuery.data === undefined) return
    form.reset(toUserRoleScopeFormValues(roleScopeQuery.data))
  }, [form, roleScopeQuery.data, userQuery.data])

  /**
   * The roles catalogue is authoritative, so it supplies every option together with
   * the scope types each role permits.
   *
   * Without `admin.role.view` the catalogue is never read, and the assignment's own
   * `roleName` (the server-resolved role CODE) is all that is available. That is
   * shown verbatim rather than translated: the Arabic label lives only in the
   * catalogue, so rendering anything else here would mean inventing one. An empty
   * `allowedScopeTypes` leaves the scope-type choices unfiltered for that role,
   * which is the backend's decision to enforce anyway.
   */
  const roles = useMemo(() => {
    const byId = new Map<string, RoleOption>()
    for (const role of rolesQuery.data ?? []) {
      byId.set(role.id, {
        id: role.id,
        nameAr: role.nameAr,
        allowedScopeTypes: role.allowedScopeTypes,
      })
    }
    if (assignment !== null && !byId.has(assignment.roleId)) {
      byId.set(assignment.roleId, {
        id: assignment.roleId,
        nameAr: assignment.roleName,
        allowedScopeTypes: [],
      })
    }
    // Only offered as a choice when the catalogue is readable; otherwise the role is
    // rendered as a resolved value, never as a picker over an unverified list.
    return [...byId.values()]
  }, [assignment, rolesQuery.data])

  const isLoading =
    userQuery.isLoading ||
    (canViewRoleCatalog && roleScopeQuery.isLoading) ||
    (canSelectRoles && rolesQuery.isLoading)

  const submit = async (values: UserRoleScopeFormValues) => {
    if (userId === undefined) return
    form.clearErrors()
    try {
      await submitFeedback(async () => {
        await replaceMutation.mutateAsync({
          userId,
          request: toReplaceUserRoleScopeRequest(values),
        })
        toast.success({ title: 'تم حفظ دور المستخدم ونطاقه.' })
      })
    } catch (error: unknown) {
      const apiError = normalizeApiError(error)
      setFormServerErrors(form, apiError.fieldErrors, {
        schemaKeys: ['assignment', 'expectedRowVersion'],
      })
      const firstFieldError = apiError.fieldErrors[0]
      if (firstFieldError !== undefined) {
        form.setError('assignment', { type: 'server', message: firstFieldError.messageAr })
      }
      form.setError('root.serverError', {
        type: 'server',
        message: apiError.detailAr ?? apiError.titleAr,
      })
    }
  }

  /**
   * Metadata-only edit through the shared dialog. The version submitted is the
   * one from the detail read the dialog was seeded from, so a concurrent profile
   * change is refused as a 409 rather than silently overwritten. No status,
   * username, password, role or scope is touched here, and a successful save
   * stays on this page so the operator reviews the re-read account in place.
   */
  const submitEdit = async (values: UserFormValues) => {
    const user = userQuery.data
    if (user === undefined) return
    await submitFeedback(
      async () => {
        await updateMutation.mutateAsync({
          userId: user.id,
          request: toUpdateUserRequest(values, user.rowVersion),
        })
        toast.success({ title: 'تم حفظ تعديلات المستخدم.' })
        setEditDialogOpen(false)
      },
      { conflictGuidanceAr: USER_METADATA_CONFLICT_GUIDANCE_AR },
    )
  }

  const retryUserData = () => {
    void userQuery.refetch()
    if (canViewRoleCatalog) void roleScopeQuery.refetch()
    if (canSelectRoles) void rolesQuery.refetch()
    void employeeQuery.refetch()
  }

  const submitLink = async () => {
    if (userId === undefined || selectedEmployeeId === '') return
    try {
      await submitFeedback(async () => {
        await linkMutation.mutateAsync({
          userId,
          request: { employeeId: selectedEmployeeId },
        })
        toast.success({ title: 'تم ربط الموظف بحساب المستخدم.' })
      })
      setLinkDialogOpen(false)
      setSelectedEmployeeId('')
      setSelectedEmployeeOption(null)
    } catch {
      // The shared feedback hook already rendered the Arabic error; leave the dialog open.
    }
  }

  const confirmUnlink = async () => {
    if (userId === undefined || linkedEmployeeId === null) return
    try {
      await submitFeedback(async () => {
        await unlinkMutation.mutateAsync({ userId, employeeId: linkedEmployeeId })
        toast.success({ title: 'تم فصل الموظف عن الحساب نهائياً.' })
      })
      setUnlinkDialogOpen(false)
    } catch {
      // A rejected unlink keeps the dialog open and the authoritative state visible.
    }
  }

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="تفاصيل المستخدم"
        subtitle="إدارة دور المستخدم ونطاقه ضمن نطاق العمل الحالي."
        toolbar={
          <div className="flex flex-wrap items-center gap-3">
            {canManage ? (
              <Button type="button" onClick={() => setEditDialogOpen(true)}>
                <IconEdit aria-hidden data-icon="inline-start" />
                تعديل
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              onClick={() => navigate(ROUTE_PATHS.adminUsers)}
            >
              <IconArrowRight aria-hidden data-icon="inline-start" />
              العودة إلى المستخدمين
            </Button>
          </div>
        }
      />

      {isLoading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner />
        </div>
      ) : userQuery.isError ||
        (canViewRoleCatalog && roleScopeQuery.isError) ||
        (canSelectRoles && rolesQuery.isError) ? (
        <ErrorState
          title="تعذّر تحميل تعيين المستخدم"
          description="تعذّر جلب المستخدم ودوره من الخادم. تحقق من الاتصال ثم أعد المحاولة."
          action={
            <Button type="button" variant="outline" onClick={retryUserData}>
              إعادة المحاولة
            </Button>
          }
        />
      ) : userQuery.data === undefined ? (
        <ErrorState
          title="تعذّر تحميل تفاصيل المستخدم"
          description="لا تتوفر بيانات حساب المستخدم المحدد."
        />
      ) : (
        <div className="grid gap-6">
          <ContentCard title="بيانات الحساب" description="بيانات الحساب كما أعادها الخادم.">
            <div className="grid gap-4 sm:grid-cols-3">
              <DetailField label="الاسم">{userDisplayName(userQuery.data)}</DetailField>
              <DetailField label="البريد الإلكتروني" ltr>
                {userQuery.data.email}
              </DetailField>
              <DetailField label="معرّف المستخدم">
                <span dir="ltr">{formatUuid(userQuery.data.id)}</span>
              </DetailField>
              <DetailField label="الحالة">
                <StatusBadge entity="user" status={userQuery.data.status} />
              </DetailField>
              <DetailField label="آخر دخول" ltr={userQuery.data.lastLoginUtc != null}>
                {userQuery.data.lastLoginUtc != null
                  ? formatDateTime(userQuery.data.lastLoginUtc)
                  : 'لم يسجّل الدخول بعد'}
              </DetailField>
              <DetailField label="تاريخ الإنشاء" ltr>
                {formatDateTime(userQuery.data.createdAtUtc)}
              </DetailField>
            </div>
          </ContentCard>

          <ContentCard
            title="ربط الموظف"
            description="الربط عملية لمرة واحدة. الفصل نهائي ولا يمكن إعادة ربط الموظف بعده."
          >
            <div className="flex flex-wrap items-center gap-3">
              <DetailField label="الموظف المرتبط">
                {linkedEmployeeId === null
                  ? 'لا يوجد موظف مرتبط'
                  : (userQuery.data.employeeName ?? formatUuid(linkedEmployeeId))}
              </DetailField>
              {canManageOrganization ? (
                linkedEmployeeId === null ? (
                  <Button type="button" onClick={() => setLinkDialogOpen(true)}>
                    ربط موظف
                  </Button>
                ) : canOfferUnlink ? (
                  <Button
                    type="button"
                    variant="destructive"
                    loading={unlinkMutation.isPending}
                    onClick={() => setUnlinkDialogOpen(true)}
                  >
                    فصل الموظف
                  </Button>
                ) : null
              ) : null}
            </div>
          </ContentCard>

          {/* Without admin.role.view the assignment cannot even be read, so
              the editor (and its role/scope controls) is not rendered at all;
              the profile and employee-link cards above remain visible. */}
          {canViewRoleCatalog ? (
            <UserRoleScopeEditor
              canManage={canManage}
              canSelectRoles={canSelectRoles}
              form={form}
              isPending={replaceMutation.isPending}
              isRoleCatalogLoading={rolesQuery.isLoading}
              onSubmit={submit}
              roles={roles}
              loadScopeOptions={scopeSelector.loadOptions}
              scopeSelectorReady={scopeSelector.scopeReady}
              scopeLabelAr={scopeLabelAr}
            />
          ) : null}

          <Dialog open={linkDialogOpen} onOpenChange={setLinkDialogOpen}>
            <DialogContent dir="rtl">
              <DialogHeader>
                <DialogTitle>ربط موظف بالحساب</DialogTitle>
              </DialogHeader>
              <AsyncSelect<Employee>
                value={selectedEmployeeId === '' ? null : selectedEmployeeId}
                initialOption={selectedEmployeeOption}
                onValueChange={(value, option) => {
                  setSelectedEmployeeId(value ?? '')
                  setSelectedEmployeeOption(option ?? null)
                }}
                loadOptions={loadEmployeeOptions}
                placeholder="ابحث عن الموظف بالاسم"
                emptyMessage="لا يوجد موظف مطابق"
                errorMessage="تعذّر تحميل الموظفين"
                loadingMessage="جارٍ تحميل الموظفين…"
                retryErrorLabel="إعادة المحاولة"
                maxResults={20}
                inputProps={{ 'aria-label': 'اختر الموظف' }}
              />
              {selectedEmployeeOption !== null ? (
                <p className="text-sm text-muted-foreground">
                  الموظف المحدد: {selectedEmployeeOption.label}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  loading={linkMutation.isPending}
                  disabled={selectedEmployeeId === ''}
                  onClick={() => void submitLink()}
                >
                  تأكيد الربط
                </Button>
                <Button type="button" variant="outline" onClick={() => setLinkDialogOpen(false)}>
                  إلغاء
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <ConfirmDialog
            open={unlinkDialogOpen}
            onOpenChange={setUnlinkDialogOpen}
            title="فصل الموظف عن الحساب نهائياً"
            message="سيُفصل الموظف عن هذا الحساب ولا يمكن ربطه بأي حساب آخر بعد ذلك. تأكد من تعطيل الموظف وإيقاف الحساب قبل المتابعة."
            confirmLabel="فصل الموظف نهائياً"
            variant="destructive"
            busy={unlinkMutation.isPending}
            onConfirm={() => void confirmUnlink()}
          />

          <UserFormDialog
            user={userQuery.data}
            open={editDialogOpen}
            isPending={updateMutation.isPending}
            onOpenChange={setEditDialogOpen}
            onSubmit={submitEdit}
            roles={[]}
          />
        </div>
      )}
    </div>
  )
}

export default UserDetailPage
