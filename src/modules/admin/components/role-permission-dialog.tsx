import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { reportApiError } from '@/shared/services/api-error'

import { RolePermissionMatrixField } from '@/modules/admin/components/role-permission-matrix-field'
import { useReplaceRolePermissionsMutation } from '@/modules/admin/hooks/use-admin-mutations'
import { usePermissionsQuery, useRoleQuery } from '@/modules/admin/hooks/use-admin-queries'
import {
  applyRolePermissionsServerError,
  classifyRolePermissionWriteError,
  ROLE_STALE_VERSION_MESSAGE_AR,
  rolePermissionsSchema,
  toPermissionMatrixRows,
  toReplaceRolePermissionsRequest,
  type RolePermissionsFormValues,
} from '@/modules/admin/schemas/role-permissions.schemas'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { Form } from '@/shared/forms/form'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { Button } from '@/shared/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/dialog'
import { toast } from '@/shared/ui/toast-manager'
import type { RoleProjection } from '@/modules/admin/types/role.types'

const EMPTY_VALUES: RolePermissionsFormValues = { permissionCodes: [] }

export interface RolePermissionDialogProps {
  /** Role whose permission assignment is edited; `null` keeps the dialog idle. */
  role: RoleProjection | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * The `admin.role.manage` decision, resolved by the parent.
   *
   * The dialog owns no session read: the parent (`RolesCatalogPage`) resolves
   * the permission through `usePermission()` and passes the result down, so
   * the gate is EXPLICIT here instead of being implied by the mount site.
   * Without it the dialog renders nothing and replaces nothing.
   */
  canManage: boolean
}

/**
 * Role permission assignment matrix. The catalog and the effective permissions
 * of every user remain server-owned; this dialog only replaces the permission
 * list of one role definition through the contract PUT, preserving the role's
 * code, name, status, and row version verbatim.
 */
export function RolePermissionDialog({
  role,
  open,
  onOpenChange,
  canManage,
}: RolePermissionDialogProps) {
  const permissionsQuery = usePermissionsQuery()
  // The selected role arrives as a prop from the catalog, but the stale-version recovery
  // needs the same reloadable role query the full page uses. The result is only a refetch
  // handle here: the matrix still renders the role the parent opened the dialog with.
  const roleQuery = useRoleQuery(role === null ? undefined : role.id)
  const replaceMutation = useReplaceRolePermissionsMutation()
  const submitFeedback = useSubmitFeedback()
  const { confirm, element: confirmElement } = useConfirm()
  const form = useForm<RolePermissionsFormValues>({
    resolver: zodResolver(rolePermissionsSchema),
    defaultValues: EMPTY_VALUES,
  })

  useEffect(() => {
    if (!open) return
    form.reset({ permissionCodes: role === null ? [] : [...role.permissionCodes] })
  }, [form, open, role])

  const submit = async (values: RolePermissionsFormValues) => {
    if (role === null) return
    if (!canManage) return
    form.clearErrors()
    // Same confirmation gate and Arabic copy as the full page: this dialog submits the
    // same whole-list replacement, so it must be accepted with the same warning.
    const result = await confirm({
      title: 'تأكيد حفظ صلاحيات الدور',
      message:
        'سيتم استبدال قائمة صلاحيات هذا الدور بالكامل. يعيد الخادم احتساب الصلاحيات الفعلية حسب نطاق كل مستخدم.',
      confirmLabel: 'حفظ الصلاحيات',
      cancelLabel: 'إلغاء',
    })
    if (!result.confirmed) return

    try {
      await submitFeedback(
        async () => {
          await replaceMutation.mutateAsync({
            roleId: role.id,
            request: toReplaceRolePermissionsRequest(values, role),
          })
          toast.success({ title: 'تم حفظ صلاحيات الدور.' })
          onOpenChange(false)
        },
        { conflictGuidanceAr: ROLE_STALE_VERSION_MESSAGE_AR },
      )
    } catch (error: unknown) {
      // Same classification as the full page: this dialog submits the same operation, so an
      // identical failure must be explained identically rather than falling through to the
      // generic per-status copy.
      const outcome = classifyRolePermissionWriteError(error)

      if (outcome.kind === 'stale-version') {
        // Same recovery as the full page: someone changed this role after the form loaded.
        // Reload the role data instead of replaying a write against a version that no longer
        // exists, and leave the dialog open so the admin reviews the refreshed state.
        reportApiError(error, { conflictGuidanceAr: ROLE_STALE_VERSION_MESSAGE_AR })
        await roleQuery.refetch()
        return
      }

      if (outcome.kind === 'scope-mismatch') {
        reportApiError(error)
        return
      }

      applyRolePermissionsServerError(form, error)
    }
  }

  const rows = role === null ? [] : toPermissionMatrixRows(permissionsQuery.data ?? [], role)
  const catalogUnavailable = permissionsQuery.isPending || permissionsQuery.isError
  const isEmptyCatalog = !catalogUnavailable && rows.length === 0

  // The gate is EXPLICIT: without `admin.role.manage` the dialog renders
  // nothing, so the matrix is never reachable. The parent already hides the
  // trigger, so this is the same visible result for every role.
  if (!canManage) {
    return null
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent size="lg" dir="rtl">
          <DialogHeader>
            <DialogTitle>تعديل صلاحيات الدور</DialogTitle>
            <DialogDescription>
              {role === null
                ? 'اختر دوراً من القائمة لتعديل صلاحياته.'
                : `${role.nameAr} — يستبدل الحفظ قائمة صلاحيات الدور بالكامل، ويعيد الخادم احتساب الصلاحيات الفعلية لكل مستخدم.`}
            </DialogDescription>
          </DialogHeader>

          {permissionsQuery.isPending ? (
            <LoadingSpinner className="min-h-32" label="جارٍ تحميل كتالوج الصلاحيات..." />
          ) : null}

          {permissionsQuery.isError ? (
            <ErrorState
              title="تعذّر تحميل كتالوج الصلاحيات"
              description="لا يمكن تعديل صلاحيات الدور قبل تحميل الكتالوج المعتمد من الخادم."
              action={
                <Button onClick={() => void permissionsQuery.refetch()}>إعادة المحاولة</Button>
              }
            />
          ) : null}

          {isEmptyCatalog ? (
            <p
              role="status"
              className="rounded-md border border-border bg-muted/30 p-4 text-sm text-muted-foreground"
            >
              لا توجد صلاحيات متاحة في الكتالوج الحالي.
            </p>
          ) : null}

          {!catalogUnavailable && rows.length > 0 && role !== null ? (
            <Form {...form}>
              <form
                noValidate
                aria-busy={replaceMutation.isPending}
                className="grid gap-5"
                onSubmit={form.handleSubmit(submit)}
              >
                <RolePermissionMatrixField
                  control={form.control}
                  disabled={replaceMutation.isPending}
                  idPrefix="role-permission-dialog"
                  rows={rows}
                />
                <DialogFooter>
                  <Button type="submit" loading={replaceMutation.isPending}>
                    حفظ الصلاحيات
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={replaceMutation.isPending}
                    onClick={() => onOpenChange(false)}
                  >
                    إلغاء
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          ) : null}
        </DialogContent>
      </Dialog>
      {confirmElement}
    </>
  )
}
