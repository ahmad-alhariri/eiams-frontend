import { IconBan, IconCircleCheck, IconEdit, IconPlus } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'
import { generatePath, useNavigate } from 'react-router'

import { ROUTE_PATHS } from '@/config/routes'
import { usePermission } from '@/modules/auth/hooks/use-permission'
import { UserFormDialog } from '@/modules/admin/components/user-form-dialog'
import {
  useCreateUserMutation,
  useSetUserStatusMutation,
  useUpdateUserMutation,
} from '@/modules/admin/hooks/use-admin-mutations'
import {
  toCreateUserRequest,
  toUpdateUserRequest,
  type UserFormValues,
} from '@/modules/admin/schemas/user.schemas'
import { useRolesQuery, useUsersQuery } from '@/modules/admin/hooks/use-admin-queries'
import type { ListUsersQuery } from '@/modules/admin/types/admin.types'
import {
  userDisplayName,
  type UserAccountStatus,
  type UserDirectoryRow,
} from '@/modules/admin/types/user.types'
import { buildRoleLabelMap, resolveRoleLabelAr } from '@/modules/admin/utils/role-labels'
import { ErrorState } from '@/shared/feedback/error-state'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import { toast } from '@/shared/ui/toast-manager'
import { pageRows } from '@/shared/utils/table-data'

const userColumnHelper = createColumnHelper<typeof dataTableFeatures, UserDirectoryRow>()

/**
 * Enterprise-scoped directory of application accounts.
 *
 * The v1 API owns the pagination and the text search, and it authorizes this read
 * against the Enterprise scope specifically: `UserAdministrationAuthorization`
 * requires both `admin.user.manage` and an Enterprise assignment, so a Site or
 * Warehouse administrator never reaches it. Account creation, editing, and status
 * changes are available to `admin.user.manage` holders; everyone else sees a
 * read-only directory.
 */
function UsersListPage() {
  const navigate = useNavigate()
  const { has } = usePermission()
  const canManage = has('admin.user.manage')
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<UserAccountStatus | undefined>()
  const [noAssignment, setNoAssignment] = useState(false)
  const [dialogUser, setDialogUser] = useState<UserDirectoryRow | null | undefined>(undefined)

  const usersQueryInput = useMemo<ListUsersQuery>(
    () => ({
      // The backend binds a 1-based `page`. The generated operations map advertised
      // `pageIndex`, which the server does not read: it was silently ignored and
      // every "page 2" request returned page 1.
      page: currentPage,
      pageSize,
      ...(search === '' ? {} : { search }),
      // Both filters are already bound by the server (`GetUsersController`) and
      // forwarded by the service. An unset filter is OMITTED, not sent as
      // `undefined`, which axios would serialize as the literal string "undefined".
      ...(status === undefined ? {} : { status }),
      ...(noAssignment ? { hasRoleScope: false } : {}),
    }),
    [currentPage, pageSize, search, status, noAssignment],
  )
  const usersQuery = useUsersQuery(usersQueryInput)
  // The role catalogue is the ONLY source of the Arabic label, and reading it needs
  // `admin.role.view` — which `admin.user.manage` does not imply. So the query stays
  // gated on both codes, exactly as before, and the column falls back to the served
  // role code when the catalogue was never fetched. Widening this gate would turn a
  // 403 into an error state on a directory the viewer is allowed to read.
  const canSelectRoles = canManage && has('admin.role.view')
  const rolesQuery = useRolesQuery(canSelectRoles)
  const roleLabels = useMemo(() => buildRoleLabelMap(rolesQuery.data), [rolesQuery.data])
  const createMutation = useCreateUserMutation()
  const updateMutation = useUpdateUserMutation()
  const statusMutation = useSetUserStatusMutation()
  const submitFeedback = useSubmitFeedback()
  const { confirm, element: confirmElement } = useConfirm()
  /**
   * The role catalogue is a SECONDARY read: the directory comes from
   * `usersQuery`, and the roles only fill the create dialog's role picker. The
   * list is collapsed into an empty array, so a FAILED read used to render
   * exactly like "no roles are configured" — the picker came up empty and
   * disabled, with no Arabic reason and no retry, and nothing on the page
   * said the catalogue never arrived. A failed secondary read must stay
   * DISTINGUISHABLE from an empty one, so the failure gets its OWN surface,
   * independent of the directory read, and the create action stays closed
   * until the catalogue is readable.
   */
  const rolesUnavailable = rolesQuery.isError

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setPage(1)
      setSearch(nextSearch)
    },
    [setPage],
  )

  const handleStatusChange = useCallback(
    (value: string | null) => {
      setPage(1)
      setStatus(value === 'Active' || value === 'Suspended' ? value : undefined)
    },
    [setPage],
  )

  const handleNoAssignmentChange = useCallback(
    (checked: boolean) => {
      setPage(1)
      setNoAssignment(checked)
    },
    [setPage],
  )

  const openCreate = useCallback(() => setDialogUser(null), [])
  const openEdit = useCallback((user: UserDirectoryRow) => setDialogUser(user), [])
  // The detail path comes from the route registry, so a row cannot drift onto a
  // second, hand-written URL shape if the declared route ever changes.
  const openDetail = useCallback(
    (user: UserDirectoryRow) =>
      navigate(generatePath(ROUTE_PATHS.adminUserDetail, { userId: user.id })),
    [navigate],
  )
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogUser(undefined)
  }, [])
  const submitForm = useCallback(
    async (values: UserFormValues) => {
      const user = dialogUser ?? null
      await submitFeedback(async () => {
        if (user === null) {
          const created = await createMutation.mutateAsync(toCreateUserRequest(values))
          toast.success({ title: 'تمت إضافة المستخدم.' })
          // Land on the account just created: its id is authoritative from the
          // create response, so the operator can assign an employee or review the
          // stored assignment without re-searching the directory. Editing never
          // navigates — it stays on the list.
          navigate(generatePath(ROUTE_PATHS.adminUserDetail, { userId: created.id }))
        } else {
          await updateMutation.mutateAsync({
            userId: user.id,
            request: toUpdateUserRequest(values, user.rowVersion),
          })
          toast.success({ title: 'تم حفظ تعديلات المستخدم.' })
        }
        setDialogUser(undefined)
      })
    },
    [createMutation, dialogUser, navigate, submitFeedback, updateMutation],
  )

  const handleToggleStatus = useCallback(
    async (user: UserDirectoryRow) => {
      const nextStatus = user.status === 'Active' ? 'Suspended' : 'Active'
      const isSuspending = nextStatus === 'Suspended'
      const name = userDisplayName(user)
      const result = await confirm({
        title: isSuspending ? 'تأكيد إيقاف المستخدم' : 'تأكيد تنشيط المستخدم',
        message: isSuspending
          ? `هل تريد إيقاف حساب "${name}"؟ يفقد المستخدم الوصول حتى إعادة التنشيط.`
          : `هل تريد تنشيط حساب "${name}"؟ يعود المستخدم للوصول حسب صلاحياته المعتمدة.`,
        confirmLabel: isSuspending ? 'إيقاف' : 'تنشيط',
        variant: isSuspending ? 'destructive' : 'confirm',
      })
      if (!result.confirmed) return
      await submitFeedback(async () => {
        // Suspension is its own operation: it carries the security guards and revokes
        // refresh tokens, and it no longer needs fields the caller cannot read.
        await statusMutation.mutateAsync({
          userId: user.id,
          request: { status: nextStatus, expectedRowVersion: user.rowVersion },
        })
        toast.success({ title: isSuspending ? 'تم إيقاف المستخدم.' : 'تم تنشيط المستخدم.' })
      })
    },
    [confirm, statusMutation, submitFeedback],
  )

  const columns = useMemo(
    () =>
      userColumnHelper.columns([
        userColumnHelper.accessor('firstName', {
          id: 'displayName',
          header: 'اسم المستخدم',
          // The backend stores the name as two fields and never composes one, so
          // the table does the same rather than reading a `displayName` that does
          // not exist on the wire.
          cell: ({ row }) => (
            <span className="font-semibold text-foreground">{userDisplayName(row.original)}</span>
          ),
        }),
        userColumnHelper.accessor('email', {
          id: 'email',
          header: 'البريد الإلكتروني',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        userColumnHelper.accessor('roleName', {
          id: 'roleName',
          header: 'الدور',
          // The directory row carries the role CODE (`SYSTEM_ADMIN`), not a label:
          // `GetUsersQueryHandler` projects `Role.Name`. The Arabic label lives
          // only in the role catalogue, so it is resolved from there and the code
          // is shown verbatim when the catalogue was never read. Rendering a
          // placeholder instead would claim a fact the server never stated.
          cell: ({ row }) => {
            const label = resolveRoleLabelAr(roleLabels, row.original.roleId, row.original.roleName)
            return label === null ? (
              <span className="text-muted-foreground">—</span>
            ) : (
              <span>{label}</span>
            )
          },
        }),
        userColumnHelper.accessor('status', {
          id: 'status',
          header: 'الحالة',
          cell: ({ getValue }) => <StatusBadge entity="user" status={getValue()} />,
        }),
        ...(canManage
          ? [
              userColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => {
                  const user = row.original
                  const name = userDisplayName(user)
                  const isSuspending = user.status === 'Active'
                  return (
                    <div
                      className="flex items-center gap-1"
                      // The row is clickable and keyboard-activatable. Both the
                      // click and the Enter/Space keydown of these action
                      // buttons bubble to the row, so stop them here: an edit
                      // or status action must open its own UI, not the detail.
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`تعديل ${name}`}
                        onClick={() => openEdit(user)}
                      >
                        <IconEdit aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={isSuspending ? `إيقاف ${name}` : `تنشيط ${name}`}
                        onClick={() => void handleToggleStatus(user)}
                      >
                        {isSuspending ? <IconBan aria-hidden /> : <IconCircleCheck aria-hidden />}
                      </Button>
                    </div>
                  )
                },
              }),
            ]
          : []),
      ]),
    [canManage, openEdit, handleToggleStatus, roleLabels],
  )

  const page = usersQuery.data

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="المستخدمون"
        subtitle="إدارة حسابات المستخدمين على نطاق المؤسسة بالكامل."
        toolbar={
          <div className="grid w-full gap-3 sm:w-auto sm:grid-cols-3">
            <div className="flex min-w-36 flex-col gap-2">
              <span className="text-sm font-medium text-foreground">الحالة</span>
              <Select value={status ?? 'all'} onValueChange={handleStatusChange}>
                <SelectTrigger aria-label="تصفية حسب حالة المستخدم">
                  <SelectValue>
                    {status === undefined ? 'الكل' : status === 'Active' ? 'نشط' : 'موقوف'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">الكل</SelectItem>
                  <SelectItem value="Active">نشط</SelectItem>
                  <SelectItem value="Suspended">موقوف</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex min-w-44 flex-col gap-2">
              <span className="text-sm font-medium text-foreground">الإسناد</span>
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={noAssignment}
                  onCheckedChange={handleNoAssignmentChange}
                  aria-label="بدون إسناد دور"
                />
                <span className="text-sm text-foreground">بدون إسناد دور</span>
              </div>
            </div>
            {canManage ? (
              <div className="flex items-end">
                <Button type="button" onClick={openCreate} disabled={rolesUnavailable}>
                  <IconPlus aria-hidden data-icon="inline-start" />
                  مستخدم جديد
                </Button>
              </div>
            ) : null}
          </div>
        }
      />

      <ContentCard
        title="قائمة المستخدمين"
        description="ابحث بالبريد الإلكتروني أو الاسم، ثم تنقّل بين صفحات الخادم."
      >
        {rolesUnavailable ? (
          <ErrorState
            title="تعذّر تحميل الأدوار"
            description="تعذّر جلب قائمة الأدوار، فلا يمكن إنشاء مستخدم جديد حتى تُحمَّل. حاول مرة أخرى."
            action={
              <Button type="button" onClick={() => void rolesQuery.refetch()}>
                إعادة المحاولة
              </Button>
            }
          />
        ) : null}
        <DataTableServer
          columns={columns}
          data={pageRows(page, usersQuery.isError)}
          isLoading={usersQuery.isLoading}
          isFetching={usersQuery.isFetching}
          isError={usersQuery.isError}
          onRowClick={openDetail}
          onRetry={() => void usersQuery.refetch()}
          errorTitle="تعذّر تحميل المستخدمين"
          errorMessage="تعذّر جلب قائمة المستخدمين. حاول مرة أخرى."
          emptyTitle="لا يوجد مستخدمون"
          emptyDescription="لم يتم العثور على مستخدمين يطابقون معايير البحث الحالية."
          page={currentPage}
          pageSize={pageSize}
          totalCount={page?.meta.totalItems ?? null}
          totalPages={page?.meta.totalPages ?? null}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          // The server searches `Email`, `FirstName` and `LastName` and nothing
          // else — `GetUsersQueryHandler` builds the LIKE predicate from those
          // three. Naming the login here promised a match the API cannot make.
          searchPlaceholder="ابحث بالبريد الإلكتروني أو الاسم..."
        />
      </ContentCard>

      <UserFormDialog
        user={dialogUser ?? null}
        open={dialogUser !== undefined}
        isPending={createMutation.isPending || updateMutation.isPending || statusMutation.isPending}
        onOpenChange={closeDialog}
        onSubmit={submitForm}
        roles={rolesQuery.data ?? []}
      />
      {confirmElement}
    </div>
  )
}

export default UsersListPage
