import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useMemo } from 'react'
import { useForm, useWatch } from 'react-hook-form'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import {
  useOrganizationalUnitsQuery,
  useSitesQuery,
} from '@/modules/organization/hooks/use-organization-queries'
import {
  emptyWarehouseFormValues,
  toWarehouseFormValues,
  warehouseFormSchema,
  type WarehouseFormValues,
} from '@/modules/warehouse/schemas/warehouse.schemas'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/shared/forms/form'
import { submitWithServerErrors } from '@/shared/forms/server-errors'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { ErrorState } from '@/shared/feedback/error-state'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { Button } from '@/shared/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/shared/ui/select'
import type { Warehouse } from '@/modules/warehouse/types/warehouse.api-types'

const SERVER_ERROR_KEYS = [
  'siteId',
  'code',
  'name',
  'organizationalUnitId',
  'warehouseType',
  'canHoldStock',
] as const

/** Arabic note shown in place of an editable control on the create-only fields. */
const CREATE_ONLY_NOTE = 'يُحدَّد الموقع والرمز عند إنشاء المستودع ولا يمكن تعديلهما بعد ذلك.'

/**
 * Arabic hint shown when the session cannot read sites or organizational
 * units (`organization.view` missing). On edit the warehouse's own values are
 * still displayed and the remaining fields stay saveable; on create the two
 * pickers are disabled rather than replaced by a blocking error state.
 */
const CREATE_LOOKUP_DENIED_NOTE =
  'لا تملك صلاحية عرض المواقع أو الوحدات التنظيمية، فلا يمكن اختيارهما لإنشاء مستودع. اطلب من مسؤول النظام منحك صلاحية عرض بيانات المنظمة.'
const EDIT_LOOKUP_DENIED_NOTE =
  'لا تملك صلاحية عرض المواقع أو الوحدات التنظيمية؛ تظهر القيم المسجّلة على المستودع كما هي دون إمكانية تغييرها، ويمكنك تعديل بقية الحقول وحفظها.'
// The update wire requires an organizational unit, so without one the form
// cannot be saved at all - do not promise otherwise.
const EDIT_LOOKUP_DENIED_NO_UNIT_NOTE =
  'لا تملك صلاحية عرض المواقع أو الوحدات التنظيمية؛ المستودع بلا وحدة تنظيمية ولا يمكن تعيينها أو حفظ التعديلات دون تلك الصلاحية. اطلب من مسؤول النظام تعيين وحدة تنظيمية أولاً.'

export interface WarehouseFormDialogProps {
  warehouse: Warehouse | null | undefined
  open: boolean
  isPending: boolean
  onOpenChange: (open: boolean) => void
  onSubmit: (values: WarehouseFormValues) => Promise<void>
}

export function WarehouseFormDialog({
  warehouse,
  open,
  isPending,
  onOpenChange,
  onSubmit,
}: WarehouseFormDialogProps) {
  const isCreate = warehouse === null || warehouse === undefined
  const { has } = usePermission()
  // `GET /sites` and `GET /organizational-units` both require
  // `organization.view` on the server, while this dialog is reachable with
  // `warehouse.manage` alone. Never fetch a lookup the actor cannot read: on
  // edit the warehouse's own site/unit values stay visible and the rest of
  // the form stays saveable; on create the two pickers are disabled with an
  // Arabic hint instead of an ErrorState that would block the whole form.
  // The create wire still requires siteId and organizationalUnitId
  // (CreateWarehouseController.RequestBody), so a denied actor cannot create
  // a warehouse until a permitted user supplies them - that is a validation
  // gap, not a 403.
  const canViewOrganization = has('organization.view')
  const form = useForm<WarehouseFormValues>({
    resolver: zodResolver(warehouseFormSchema(isCreate)),
    defaultValues: emptyWarehouseFormValues(),
  })
  // One-based on both reads: org.service clamps a page below 1, and 1 is the
  // honest value the contract's `[Range(1, …)]` Page validator accepts.
  const sitesQuery = useSitesQuery(
    { page: 1, pageSize: MAX_WIRE_PAGE_SIZE },
    { enabled: open && canViewOrganization },
  )
  const organizationalUnitsQuery = useOrganizationalUnitsQuery(
    { page: 1, pageSize: MAX_WIRE_PAGE_SIZE },
    { enabled: open && canViewOrganization },
  )

  useEffect(() => {
    if (!open) return

    form.reset(toWarehouseFormValues(warehouse ?? null))
  }, [form, open, warehouse])

  // `siteId` binds only to the create body, so on edit it is the warehouse's own
  // site — which is also what scopes the organizational-unit options. `useWatch`
  // rather than `form.watch` keeps one subscription for all five fields and
  // stays out of the React Compiler's incompatible-library path.
  const [siteId, code, name, organizationalUnitId, warehouseType] = useWatch({
    control: form.control,
    name: ['siteId', 'code', 'name', 'organizationalUnitId', 'warehouseType'],
  })

  const organizationalUnits = useMemo(() => {
    // A disabled query can still expose data cached by an earlier authorized
    // session/scope, so the permission - not just the query state - decides
    // whether the picker may read it.
    if (!canViewOrganization) return []
    const items = organizationalUnitsQuery.data?.items ?? []
    return siteId === '' ? items : items.filter((unit) => unit.siteId === siteId)
  }, [canViewOrganization, organizationalUnitsQuery.data, siteId])

  /**
   * The organizational-unit list is a SECONDARY read: the warehouse itself is
   * saved with the fields below, and the units only supply the picker that
   * fills `organizationalUnitId`. It used to be collapsed into an empty list,
   * so a FAILED read rendered exactly like "no organizational unit exists" —
   * an empty picker with no Arabic reason and no retry, and the save silently
   * unreachable. A failed read must stay DISTINGUISHABLE from an empty one,
   * so the failure gets its OWN surface and the picker stays closed until the
   * units are readable again.
   */
  const organizationalUnitsUnavailable = canViewOrganization && organizationalUnitsQuery.isError

  const isSubmittable =
    name.trim() !== '' &&
    warehouseType.trim() !== '' &&
    organizationalUnitId !== '' &&
    !organizationalUnitsUnavailable &&
    (!isCreate || (siteId !== '' && code.trim() !== ''))

  const submit = (values: WarehouseFormValues) =>
    submitWithServerErrors(form, values, onSubmit, SERVER_ERROR_KEYS)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{isCreate ? 'إضافة مستودع' : 'تعديل المستودع'}</DialogTitle>
          <DialogDescription>
            أدخل بيانات المستودع المرجعية. إعدادات الصلاحيات والمواد تُدار في صفحات مستقلة.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            noValidate
            aria-busy={isPending}
            className="grid gap-5"
            onSubmit={form.handleSubmit(submit)}
          >
            {isCreate ? null : (
              <p
                role="note"
                className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground"
              >
                {CREATE_ONLY_NOTE}
              </p>
            )}
            {canViewOrganization ? null : (
              <p
                role="note"
                className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground"
              >
                {isCreate
                  ? CREATE_LOOKUP_DENIED_NOTE
                  : warehouse?.organizationalUnitId == null
                    ? EDIT_LOOKUP_DENIED_NO_UNIT_NOTE
                    : EDIT_LOOKUP_DENIED_NOTE}
              </p>
            )}
            {organizationalUnitsUnavailable ? (
              <ErrorState
                className="min-h-48"
                title="تعذّر تحميل الوحدات التنظيمية"
                description="تعذّر جلب قائمة الوحدات التنظيمية، فلا يمكن اختيار الوحدة ولا حفظ المستودع. حاول مرة أخرى."
                action={
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void organizationalUnitsQuery.refetch()}
                  >
                    إعادة المحاولة
                  </Button>
                }
              />
            ) : null}
            <FormField
              control={form.control}
              name="siteId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الموقع</FormLabel>
                  <Select
                    value={field.value}
                    disabled={isPending || !isCreate || !canViewOrganization}
                    onValueChange={field.onChange}
                  >
                    <FormControl>
                      <SelectTrigger aria-label="الموقع">
                        <SelectValue>
                          {(canViewOrganization
                            ? sitesQuery.data?.items.find((site) => site.id === field.value)?.name
                            : undefined) ??
                            field.value ??
                            'اختر الموقع'}
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="">اختر الموقع</SelectItem>
                      {canViewOrganization
                        ? sitesQuery.data?.items.map((site) => (
                            <SelectItem key={site.id} value={site.id}>
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{site.name}</span>
                                <span className="text-muted text-sm" dir="ltr">
                                  ({site.code})
                                </span>
                              </div>
                            </SelectItem>
                          ))
                        : null}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                  {canViewOrganization ? (
                    <ReferenceLimitNote
                      loadedCount={sitesQuery.data?.items.length}
                      totalCount={sitesQuery.data?.totalItems}
                      hint="تُعرض المواقع من أول مئة موقع فقط."
                    />
                  ) : null}
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="code"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الرمز</FormLabel>
                  <FormControl>
                    <Input
                      value={field.value}
                      disabled={isPending || !isCreate}
                      onValueChange={field.onChange}
                      placeholder="مثال: WH-001"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>اسم المستودع</FormLabel>
                  <FormControl>
                    <Input
                      value={field.value}
                      disabled={isPending}
                      onValueChange={field.onChange}
                      placeholder="اسم المستودع"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="organizationalUnitId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>الوحدة التنظيمية</FormLabel>
                  <Select
                    value={field.value}
                    disabled={isPending || organizationalUnitsUnavailable || !canViewOrganization}
                    onValueChange={field.onChange}
                  >
                    <FormControl>
                      <SelectTrigger aria-label="الوحدة التنظيمية">
                        <SelectValue>
                          {organizationalUnits.find((unit) => unit.id === field.value)?.name ??
                            field.value ??
                            'اختر الوحدة التنظيمية'}
                        </SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="">اختر الوحدة التنظيمية</SelectItem>
                      {organizationalUnits.map((unit) => (
                        <SelectItem key={unit.id} value={unit.id}>
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{unit.name}</span>
                            <span className="text-muted text-sm">{unit.unitType}</span>
                          </div>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                  {canViewOrganization ? (
                    <ReferenceLimitNote
                      loadedCount={organizationalUnitsQuery.data?.items.length}
                      totalCount={organizationalUnitsQuery.data?.totalItems}
                      hint="تُعرض الوحدات التنظيمية من أول مئة وحدة فقط."
                    />
                  ) : null}
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="warehouseType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>نوع المستودع</FormLabel>
                  <FormControl>
                    <Input
                      value={field.value}
                      disabled={isPending}
                      onValueChange={field.onChange}
                      // standard-allow: latin-attribute-example — the warehouse name example belongs to an English-language field
                      placeholder="مثال: Storage"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="canHoldStock"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>السماح بالتخزين</FormLabel>
                  <Select
                    value={field.value ? 'true' : 'false'}
                    disabled={isPending}
                    onValueChange={(next) => field.onChange(next === 'true')}
                  >
                    <FormControl>
                      <SelectTrigger aria-label="السماح بالتخزين">
                        <SelectValue>{field.value ? 'نعم' : 'لا'}</SelectValue>
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="true">نعم</SelectItem>
                      <SelectItem value="false">لا</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="submit" loading={isPending} disabled={!isSubmittable}>
                {isCreate ? 'إضافة المستودع' : 'حفظ التعديلات'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
