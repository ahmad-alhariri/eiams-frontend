import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useEffect, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'

import { useMaterialSelector } from '@/shared/selectors/adapters/material-selector'
import {
  toCreateWarehouseMaterialSettingRequest,
  toSetWarehouseMaterialSettingStatusRequest,
  toUpdateWarehouseMaterialSettingRequest,
  warehouseMaterialSettingSchema,
  type WarehouseMaterialSettingFormValues,
} from '@/modules/warehouse/schemas/warehouse-material-settings.schemas'
import {
  useCreateWarehouseMaterialSettingMutation,
  useSetWarehouseMaterialSettingStatusMutation,
  useUpdateWarehouseMaterialSettingMutation,
} from '@/modules/warehouse/hooks/use-warehouse-mutations'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from '@/shared/forms/form'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { useConfirm } from '@/shared/hooks/use-confirm'
import { useSubmitFeedback } from '@/shared/hooks/use-submit-feedback'
import { setFormServerErrors } from '@/shared/forms/server-errors'
import { normalizeApiError } from '@/shared/services/api-error'
import { AsyncSelect, type AsyncSelectOption } from '@/shared/ui/async-select'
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
import { toast } from '@/shared/ui/toast-manager'
import type { WarehouseMaterialSetting } from '@/modules/warehouse/types/warehouse.api-types'
import { catalogService } from '@/modules/catalog/services/catalog.service'

const EMPTY_VALUES: WarehouseMaterialSettingFormValues = {
  materialId: '',
  minQuantity: '',
  maxQuantity: '',
  status: 'Active',
}

export interface MaterialPickerControlProps {
  value: string
  readOnly: boolean
  disabled: boolean
  setting: WarehouseMaterialSetting | null
  materialLabel: string
  onValueChange: (value: string | null, option: AsyncSelectOption | undefined) => void
  loadOptions: (query: string) => Promise<AsyncSelectOption[]>
}

function MaterialPickerControl({
  value,
  readOnly,
  disabled,
  setting,
  materialLabel,
  onValueChange,
  loadOptions,
}: MaterialPickerControlProps) {
  const { formItemId, formDescriptionId, formMessageId } = useFormField()
  const describedBy = [formDescriptionId, formMessageId].filter(Boolean).join(' ') || undefined

  if (setting !== null) {
    return (
      <Input
        type="text"
        value={materialLabel}
        disabled
        id={formItemId}
        aria-describedby={describedBy}
      />
    )
  }

  return (
    <AsyncSelect
      value={value}
      readOnly={readOnly}
      disabled={disabled}
      placeholder="اكتب اسم المادة للبحث..."
      inputProps={{ id: formItemId, 'aria-describedby': describedBy }}
      onValueChange={onValueChange}
      loadOptions={loadOptions}
      minQueryLength={0}
      // AsyncSelect truncates the loader's rows to `maxResults` (10 by
      // default). The picker loads the wire's largest legal page, so the
      // truncation must match that page or a material beyond the tenth row
      // becomes unselectable.
      maxResults={MAX_WIRE_PAGE_SIZE}
    />
  )
}

export interface WarehouseMaterialSettingsEditorProps {
  warehouseId: string
  settings: readonly WarehouseMaterialSetting[]
  setting: WarehouseMaterialSetting | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * The `warehouse.manage` decision, resolved by the parent.
   *
   * The editor owns no session read: the parent
   * (`WarehouseMaterialSettingsOverview`) resolves `warehouse.manage` through
   * `usePermission()` and passes the result down, so the gate is EXPLICIT here
   * instead of being implied by the mount site. Without it the editor submits
   * nothing.
   */
  canManage: boolean
}

export function WarehouseMaterialSettingsEditor({
  warehouseId,
  settings,
  setting,
  open,
  onOpenChange,
  canManage,
}: WarehouseMaterialSettingsEditorProps) {
  const { confirm, element: confirmElement } = useConfirm()
  const createMutation = useCreateWarehouseMaterialSettingMutation()
  const updateMutation = useUpdateWarehouseMaterialSettingMutation()
  const statusMutation = useSetWarehouseMaterialSettingStatusMutation()
  // The wire's routes (create vs per-setting update vs per-setting status)
  // drive which mutation is in flight; the editor unifies them as one
  // "isPending" for the form's aria-busy state so the rest of the JSX reads as
  // before.
  const isPending = createMutation.isPending || updateMutation.isPending || statusMutation.isPending
  const submitFeedback = useSubmitFeedback()
  const form = useForm<WarehouseMaterialSettingFormValues>({
    resolver: zodResolver(warehouseMaterialSettingSchema),
    defaultValues: EMPTY_VALUES,
  })
  const watchedMaterialId = useWatch({ control: form.control, name: 'materialId' })
  const [materialLabel, setMaterialLabel] = useState(setting?.materialNameAr ?? '')
  const [previousSetting, setPreviousSetting] = useState(setting)
  // How many ACTIVE materials the last page held versus how many the catalog
  // reports. `totalCount` is nullable because the wire reports an unknown total
  // as null; the note below renders only when a known total exceeds the loaded
  // rows, instead of letting a material read as nonexistent.
  const [materialReference, setMaterialReference] = useState<{
    loadedCount: number
    totalCount: number | null
  } | null>(null)

  if (setting !== null && setting.materialId !== previousSetting?.materialId) {
    setPreviousSetting(setting)
    setMaterialLabel(setting.materialNameAr)
  }

  const loadMaterials = useCallback(
    async (query: string) => {
      const configuredIds = new Set(
        settings
          .filter((item) => item.materialId !== setting?.materialId)
          .map((item) => item.materialId),
      )
      const page = await catalogService.listMaterials({
        // `page` is ONE-based on the wire and in every UI control in this repo;
        // `page: 0` was answered with 400 REQUEST_VALIDATION_FAILED. No catalog
        // list binds `search` either, so that parameter is dropped rather than
        // sent as one the server silently ignored.
        page: 1,
        // The backend caps `pageSize` at 100 and truncates anything larger
        // without saying so; asking for the maximum and admitting the limit in
        // `ReferenceLimitNote` is the only honest option.
        pageSize: MAX_WIRE_PAGE_SIZE,
        status: 'Active',
      })
      setMaterialReference((previous) =>
        previous?.loadedCount === page.items.length && previous.totalCount === page.totalItems
          ? previous
          : { loadedCount: page.items.length, totalCount: page.totalItems },
      )
      // The catalog list binds no `search`, and AsyncSelect disables its own
      // filter, so a typed query can only narrow the rows already loaded. It
      // matches the same label the option renders (name + code).
      const needle = query.trim().toLocaleLowerCase('ar')
      return page.items
        .filter((material) => !configuredIds.has(material.id))
        .filter((material) =>
          needle === ''
            ? true
            : `${material.nameAr} (${material.code})`.toLocaleLowerCase('ar').includes(needle),
        )
    },
    [settings, setting],
  )

  // The selector supplies only its adapter (the option label and value); its
  // wrapper loader slices to 10, which is exactly the limit this picker must
  // not inherit, so the options are mapped here from the full page.
  const materialSelector = useMaterialSelector(loadMaterials)
  const loadMaterialOptions = useCallback(
    async (query: string) => {
      const materials = await loadMaterials(query)
      return materials.map((material) => materialSelector.options.toOption(material))
    },
    [loadMaterials, materialSelector.options],
  )

  useEffect(() => {
    if (!open) return
    form.reset(
      setting === null
        ? EMPTY_VALUES
        : {
            materialId: setting.materialId,
            minQuantity: setting.minQuantity === null ? '' : String(setting.minQuantity),
            maxQuantity: setting.maxQuantity === null ? '' : String(setting.maxQuantity),
            status: setting.status,
          },
    )
  }, [form, open, setting])

  const submit = async (values: WarehouseMaterialSettingFormValues) => {
    if (!canManage) return
    form.clearErrors()
    const result = await confirm({
      title: 'تأكيد حفظ إعداد المادة',
      message:
        'يحدّد هذا الإعداد حدّي الأدنى والأعلى للمادة في المستودع الحالي، ويُستخدم لتنبيهات انخفاض المخزون وحدوده.',
      confirmLabel: 'حفظ الإعداد',
      cancelLabel: 'إلغاء',
    })
    if (!result.confirmed) return

    try {
      await submitFeedback(async () => {
        if (setting === null) {
          await createMutation.mutateAsync(
            toCreateWarehouseMaterialSettingRequest(values, warehouseId),
          )
        } else {
          await updateMutation.mutateAsync({
            warehouseId,
            settingId: setting.id,
            request: toUpdateWarehouseMaterialSettingRequest(values),
          })
          // Status rides the dedicated per-setting status route, never the
          // threshold body, and only when it actually changed. A same-value
          // flip is a no-op the backend answers with ALREADY_ACTIVE /
          // ALREADY_INACTIVE, so it is not sent. The status mutation emits no
          // toast of its own, so this adds no duplicate toast.
          if (values.status !== setting.status) {
            await statusMutation.mutateAsync({
              warehouseId,
              settingId: setting.id,
              request: toSetWarehouseMaterialSettingStatusRequest({ status: values.status }),
            })
          }
        }
        onOpenChange(false)
        toast.success({
          title: setting === null ? 'تمت إضافة إعداد المادة.' : 'تم حفظ تعديل إعداد المادة.',
        })
      })
    } catch (error: unknown) {
      const apiError = normalizeApiError(error)
      setFormServerErrors(form, apiError.fieldErrors, {
        schemaKeys: ['materialId', 'minQuantity', 'maxQuantity', 'status'],
      })
    }
  }

  return (
    <>
      {/* The gate is EXPLICIT: without `warehouse.manage` the editor renders no
          dialog at all and its submit path is refused. The parent already
          hides the trigger, so this is the same visible result — a user who
          may not manage never reaches a form. */}
      <Dialog open={open && canManage} onOpenChange={onOpenChange}>
        <DialogContent size="lg" dir="rtl">
          <DialogHeader>
            <DialogTitle>
              {setting === null ? 'إضافة إعداد مادة' : 'تعديل إعداد المادة'}
            </DialogTitle>
            <DialogDescription>
              حدّد المادة وحدّي الأدنى والأعلى. تُترك الحقول غير المطلوبة فارغة؛ ويبقى التحقق
              الخادمي والنطاق مرجعًا نهائيًا.
            </DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form
              noValidate
              aria-busy={isPending}
              className="grid gap-4"
              onSubmit={form.handleSubmit(submit)}
            >
              <FormField
                control={form.control}
                name="materialId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>المادة</FormLabel>
                    <MaterialPickerControl
                      value={field.value}
                      readOnly={setting !== null}
                      disabled={isPending}
                      setting={setting}
                      materialLabel={materialLabel}
                      onValueChange={(value, option) => {
                        field.onChange(value ?? '')
                        setMaterialLabel(option?.label ?? '')
                      }}
                      loadOptions={loadMaterialOptions}
                    />
                    {setting !== null ? (
                      <FormDescription
                        title={`إعداد المادة الحالي: ${materialLabel}. لا يمكن تغيير المادة عند التعديل.`}
                      />
                    ) : (
                      <FormDescription title="تُعرض المواد النشطة غير المحددة مسبقًا لهذا المستودع." />
                    )}
                    <FormMessage />
                    {setting === null ? (
                      <ReferenceLimitNote
                        loadedCount={materialReference?.loadedCount}
                        totalCount={materialReference?.totalCount}
                        hint="اكتب اسم المادة أو رمزها لتضييق النتائج داخل الصفحة المحمّلة."
                      />
                    ) : null}
                  </FormItem>
                )}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="minQuantity"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>الحد الأدنى</FormLabel>
                      <FormControl>
                        <Input
                          type="text"
                          dir="ltr"
                          inputMode="decimal"
                          placeholder="مثال: 2"
                          disabled={isPending}
                          value={field.value}
                          onChange={(event) => field.onChange(event.currentTarget.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="maxQuantity"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>الحد الأعلى</FormLabel>
                      <FormControl>
                        <Input
                          type="text"
                          dir="ltr"
                          inputMode="decimal"
                          placeholder="مثال: 10"
                          disabled={isPending}
                          value={field.value}
                          onChange={(event) => field.onChange(event.currentTarget.value)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
              <FormField
                control={form.control}
                name="status"
                render={({ field, fieldState }) => (
                  <FormItem>
                    <FormLabel>الحالة</FormLabel>
                    <Select
                      value={field.value}
                      disabled={isPending || setting === null}
                      onValueChange={field.onChange}
                    >
                      <FormControl>
                        <SelectTrigger
                          aria-label="حالة الإعداد"
                          aria-invalid={fieldState.invalid || undefined}
                        >
                          <SelectValue>{field.value === 'Active' ? 'نشط' : 'غير نشط'}</SelectValue>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="Active">نشط</SelectItem>
                        <SelectItem value="Inactive">غير نشط</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button
                  type="submit"
                  loading={isPending}
                  disabled={watchedMaterialId === '' && setting === null}
                >
                  حفظ الإعداد
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isPending}
                  onClick={() => onOpenChange(false)}
                >
                  إلغاء
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>
      {confirmElement}
    </>
  )
}
