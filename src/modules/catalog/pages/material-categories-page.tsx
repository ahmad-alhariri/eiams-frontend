import { reportApiError } from '@/shared/services/api-error'
import { IconFolders, IconPlus } from '@tabler/icons-react'
import { useCallback, useMemo, useState } from 'react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { MaterialCategoryFormDialog } from '@/modules/catalog/components/material-category-form-dialog'
import { MaterialCategoryTree } from '@/modules/catalog/components/material-category-tree'
import { filterMaterialCategories } from '@/modules/catalog/components/material-category-tree.model'
import {
  useCreateMaterialCategoryMutation,
  useMoveMaterialCategoryMutation,
  useSetMaterialCategoryStatusMutation,
  useUpdateMaterialCategoryMutation,
} from '@/modules/catalog/hooks/use-catalog-mutations'
import {
  useMaterialCategoriesQuery,
  useMaterialDomainsQuery,
} from '@/modules/catalog/hooks/use-catalog-queries'
import {
  toCreateMaterialCategoryRequest,
  toMoveMaterialCategoryRequest,
  toUpdateMaterialCategoryRequest,
  type MaterialCategoryFormValues,
} from '@/modules/catalog/schemas/material-category.schemas'
import { EmptyState } from '@/shared/feedback/empty-state'
import { ErrorState } from '@/shared/feedback/error-state'
import { LoadingSpinner } from '@/shared/feedback/loading-spinner'
import { ReferenceLimitNote } from '@/shared/feedback/reference-limit-note'
import { MAX_WIRE_PAGE_SIZE } from '@/shared/api/pagination'
import { useDebounce } from '@/shared/hooks/use-debounce'
import { ContentCard } from '@/shared/layout/content-card'
import { PageHeader } from '@/shared/layout/page-header'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Input } from '@/shared/ui/input'
import { toast } from '@/shared/ui/toast-manager'
import type { MaterialCategory, RecordStatus } from '@/modules/catalog/types/catalog.types'

/**
 * Both lists behind the TREE are REFERENCE loads, not paged screens, and the
 * wire caps a page at 100 (`MAX_WIRE_PAGE_SIZE`) — `pageSize: 200` is either
 * rejected or silently truncated, and a truncated slice fails quietly: a
 * category whose parent never arrived renders as a detached root, and a domain
 * that never arrived renders as a BLANK group heading.
 *
 * So the tree asks for the largest legal page, and `ReferenceLimitNote` admits
 * the limit in Arabic when even that page is not the whole set. This is the same
 * decision `organizational-units-page.tsx` takes for the org tree, and the
 * alternative — paginating a hierarchy — would break the thing a tree is for:
 * a child on page 2 has no visible ancestor.
 */
const CATEGORY_TREE_PAGE = { page: 1, pageSize: MAX_WIRE_PAGE_SIZE } as const
const DOMAIN_REFERENCE_PAGE = {
  page: 1,
  pageSize: MAX_WIRE_PAGE_SIZE,
} as const

/** Contract-backed hierarchy with guarded create/edit/status actions for catalog managers. */
function MaterialCategoriesPage() {
  const { has } = usePermission()
  const canManage = has('catalog.manage')
  const [searchInput, setSearchInput] = useState('')
  const [dialogCategory, setDialogCategory] = useState<MaterialCategory | null | undefined>(
    undefined,
  )
  const [statusTarget, setStatusTarget] = useState<MaterialCategory | null>(null)
  const search = useDebounce(searchInput)
  const categoriesQuery = useMaterialCategoriesQuery(CATEGORY_TREE_PAGE)
  const { refetch: refetchCategories } = categoriesQuery
  const domainsQuery = useMaterialDomainsQuery(DOMAIN_REFERENCE_PAGE)
  const createMutation = useCreateMaterialCategoryMutation()
  const updateMutation = useUpdateMaterialCategoryMutation()
  const moveMutation = useMoveMaterialCategoryMutation()
  const statusMutation = useSetMaterialCategoryStatusMutation()
  const domains = useMemo(() => domainsQuery.data?.items ?? [], [domainsQuery.data])
  const categoriesPage = categoriesQuery.data
  const domainsPage = domainsQuery.data
  const categories = useMemo(
    () => filterMaterialCategories(categoriesQuery.data?.items ?? [], search),
    [categoriesQuery.data, search],
  )

  const openCreate = useCallback(() => setDialogCategory(null), [])
  const openEdit = useCallback((category: MaterialCategory) => setDialogCategory(category), [])
  const closeDialog = useCallback((open: boolean) => {
    if (!open) setDialogCategory(undefined)
  }, [])

  /**
   * Three bodies, not one "upsert":
   *  - create binds `materialDomainId`, `parentCategoryId`, `name`, `code`;
   *  - update binds `name` and `code` only — re-domaining is not exposed at all;
   *  - a parent change is its OWN command (`PUT .../parent`), fired only when the
   *    selection actually moved.
   * Sending the parent inside the update is what the old single shape invited,
   * and the update record binds no such field.
   */
  const submitForm = useCallback(
    async (values: MaterialCategoryFormValues) => {
      const category = dialogCategory ?? null
      try {
        if (category === null) {
          await createMutation.mutateAsync(toCreateMaterialCategoryRequest(values))
          toast.success({ title: 'تمت إضافة تصنيف المادة.' })
        } else {
          await updateMutation.mutateAsync({
            categoryId: category.id,
            request: toUpdateMaterialCategoryRequest(values),
          })
          const moveRequest = toMoveMaterialCategoryRequest(values, category)
          if (moveRequest !== null) {
            await moveMutation.mutateAsync({
              categoryId: category.id,
              request: moveRequest,
            })
          }
          toast.success({ title: 'تم حفظ تعديلات تصنيف المادة.' })
        }
        setDialogCategory(undefined)
      } catch (error: unknown) {
        reportApiError(error)
        throw error
      }
    },
    [createMutation, dialogCategory, moveMutation, updateMutation],
  )

  /** One command, two directions; the ordinal is derived by the hook. */
  const confirmStatusChange = useCallback(async () => {
    if (statusTarget === null) return
    const nextStatus: RecordStatus = statusTarget.status === 'Active' ? 'Inactive' : 'Active'

    try {
      await statusMutation.mutateAsync({
        categoryId: statusTarget.id,
        status: nextStatus,
      })
    } catch (error: unknown) {
      // Report the refusal and drop the captured row: its version may be the
      // one the server just refused, so it is never sent again; the re-read
      // gives the next attempt the server's current row.
      reportApiError(error)
      setStatusTarget(null)
      void refetchCategories()
      return
    }

    toast.success({
      title:
        nextStatus === 'Inactive'
          ? 'تم تعطيل التصنيف مع الاحتفاظ بالمراجع السابقة.'
          : 'تم تنشيط التصنيف من جديد.',
    })
    setStatusTarget(null)
  }, [refetchCategories, statusMutation, statusTarget])

  const isStatusTargetActive = statusTarget?.status === 'Active'

  return (
    <div dir="rtl" className="min-w-0">
      <PageHeader
        title="تصنيفات المواد"
        subtitle="استعرض التسلسل الهرمي للتصنيفات ضمن مجال كل مادة في نطاق العمل الحالي."
        toolbar={
          canManage ? (
            <Button type="button" onClick={openCreate} disabled={domainsQuery.isError}>
              <IconPlus aria-hidden data-icon="inline-start" />
              إضافة تصنيف
            </Button>
          ) : undefined
        }
      />

      <ContentCard
        title="شجرة تصنيفات المواد"
        description="تُستمد علاقة الأب والابن من قائمة التصنيفات المعتمدة في النظام، وتُحمَّل الشجرة بمرة واحدة بدل صفحات متتابعة لأن التصنيف قد يكون ابن تصنيف في صفحة أخرى."
      >
        <div className="max-w-80">
          <label
            htmlFor="material-category-tree-search"
            className="mb-2 block text-sm font-medium text-foreground"
          >
            البحث في التصنيفات المحمّلة
          </label>
          <Input
            id="material-category-tree-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.currentTarget.value)}
            placeholder="ابحث بالاسم أو الرمز ضمن ما تم تحميله من الشجرة..."
          />
        </div>

        {categoriesQuery.isLoading ? (
          <div className="flex min-h-64 items-center justify-center">
            <LoadingSpinner label="جارٍ تحميل شجرة تصنيفات المواد..." />
          </div>
        ) : null}

        {categoriesQuery.isError ? (
          <ErrorState
            title="تعذّر تحميل تصنيفات المواد"
            description="تعذّر جلب شجرة التصنيفات. حاول مرة أخرى."
            action={
              <Button type="button" onClick={() => void categoriesQuery.refetch()}>
                إعادة المحاولة
              </Button>
            }
          />
        ) : null}

        {domainsQuery.isError ? (
          <ErrorState
            title="تعذّر تحميل مجالات المواد"
            description="تعذّر جلب المجالات. حاول مرة أخرى."
            action={
              <Button type="button" onClick={() => void domainsQuery.refetch()}>
                إعادة المحاولة
              </Button>
            }
          />
        ) : null}

        {!categoriesQuery.isLoading && !categoriesQuery.isError && categories.length === 0 ? (
          <EmptyState
            icon={<IconFolders className="size-12" />}
            title={search === '' ? 'لا توجد تصنيفات مواد' : 'لا توجد تصنيفات مطابقة'}
            description={
              search === ''
                ? 'لا توجد تصنيفات مواد ضمن نطاق العمل الحالي.'
                : 'لم يتم العثور على تصنيفات تطابق عبارة البحث.'
            }
            action={
              canManage && search === '' ? (
                <Button onClick={openCreate} disabled={domainsQuery.isError}>
                  إضافة تصنيف
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {!categoriesQuery.isLoading && !categoriesQuery.isError && categories.length > 0 ? (
          <>
            <MaterialCategoryTree
              categories={categories}
              domains={domains}
              {...(canManage ? { onEdit: openEdit, onToggleStatus: setStatusTarget } : {})}
            />
            <ReferenceLimitNote
              loadedCount={categoriesPage?.items.length}
              totalCount={categoriesPage?.totalItems}
              hint="الشجرة تعرض أول مئة تصنيف من أصل المجموع، وقد ينقص منها التصنيفات الأبناء."
            />
            <ReferenceLimitNote
              loadedCount={domainsPage?.items.length}
              totalCount={domainsPage?.totalItems}
              hint="أسماء المجالات المعروضة أعلاه محمّلة من أول مئة مجال فقط."
            />
          </>
        ) : null}
      </ContentCard>
      <MaterialCategoryFormDialog
        open={dialogCategory !== undefined}
        category={dialogCategory ?? null}
        categories={categoriesPage?.items ?? []}
        domains={domains}
        isPending={createMutation.isPending || moveMutation.isPending || updateMutation.isPending}
        onOpenChange={closeDialog}
        onSubmit={submitForm}
      />
      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => !open && setStatusTarget(null)}
        title={isStatusTargetActive ? 'تعطيل تصنيف مادة' : 'تنشيط تصنيف مادة'}
        message={
          isStatusTargetActive
            ? 'سيبقى التصنيف ظاهراً في شجرة التصنيفات والسجلات السابقة، لكنه لن يكون متاحاً للاختيار في العمليات الجديدة.'
            : 'سيصبح التصنيف متاحاً مرة أخرى للاختيار في العمليات الجديدة.'
        }
        confirmLabel={isStatusTargetActive ? 'تعطيل التصنيف' : 'تنشيط التصنيف'}
        variant={isStatusTargetActive ? 'destructive' : 'confirm'}
        busy={statusMutation.isPending}
        onConfirm={() => void confirmStatusChange()}
      />
    </div>
  )
}

export default MaterialCategoriesPage
