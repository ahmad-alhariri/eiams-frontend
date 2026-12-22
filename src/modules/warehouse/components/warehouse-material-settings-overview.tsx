import { IconEdit } from '@tabler/icons-react'
import { createColumnHelper } from '@tanstack/react-table'
import { useCallback, useMemo, useState } from 'react'

import { usePermission } from '@/modules/auth/hooks/use-permission'
import { WarehouseMaterialSettingsEditor } from '@/modules/warehouse/components/warehouse-material-settings-editor'
import { useWarehouseMaterialSettingsQuery } from '@/modules/warehouse/hooks/use-warehouse-queries'
import type {
  ListWarehouseMaterialSettingsQuery,
  WarehouseMaterialSetting,
} from '@/modules/warehouse/types/warehouse.api-types'
import { StatusBadge } from '@/shared/feedback/status-badge'
import { useServerPagination } from '@/shared/hooks/use-server-pagination'
import { formatNumber } from '@/shared/utils/arabic-numbers'
import { ContentCard } from '@/shared/layout/content-card'
import { dataTableFeatures } from '@/shared/ui/data-table'
import { DataTableServer } from '@/shared/ui/data-table-server'
import { Button } from '@/shared/ui/button'
import { pageRows } from '@/shared/utils/table-data'

const settingColumnHelper = createColumnHelper<typeof dataTableFeatures, WarehouseMaterialSetting>()

export interface WarehouseMaterialSettingsOverviewProps {
  warehouseId: string
}

export function WarehouseMaterialSettingsOverview({
  warehouseId,
}: WarehouseMaterialSettingsOverviewProps) {
  const { has } = usePermission()
  const canManage = has('warehouse.manage')
  const pagination = useServerPagination()
  const { page: currentPage, pageSize, setPage, setPageSize } = pagination
  const [search, setSearch] = useState('')
  const [editorSetting, setEditorSetting] = useState<WarehouseMaterialSetting | null>(null)
  const [isEditorOpen, setIsEditorOpen] = useState(false)

  const settingsQueryInput = useMemo<ListWarehouseMaterialSettingsQuery>(
    () => ({
      page: currentPage,
      pageSize,
      ...(search === '' ? {} : { search }),
    }),
    [currentPage, pageSize, search],
  )
  const settingsQuery = useWarehouseMaterialSettingsQuery(warehouseId, settingsQueryInput)

  const handleSearchChange = useCallback(
    (nextSearch: string) => {
      setPage(1)
      setSearch(nextSearch)
    },
    [setPage],
  )

  const openCreate = useCallback(() => {
    setEditorSetting(null)
    setIsEditorOpen(true)
  }, [])
  const openEdit = useCallback((setting: WarehouseMaterialSetting) => {
    setEditorSetting(setting)
    setIsEditorOpen(true)
  }, [])
  const closeEditor = useCallback((open: boolean) => {
    // The editor owns the save flow and reports the outcome here: `false` is
    // sent only after a successful save (or an explicit cancel/dismiss), so the
    // dialog's open state must follow it. Clearing only the edited setting left
    // `isEditorOpen` true and the dialog visible after every successful save.
    setIsEditorOpen(open)
    if (!open) setEditorSetting(null)
  }, [])

  const columns = useMemo(
    () =>
      settingColumnHelper.columns([
        settingColumnHelper.accessor('materialNameAr', {
          id: 'material',
          header: 'المادة',
        }),
        settingColumnHelper.accessor((s) => s.materialCode, {
          id: 'materialCode',
          header: 'الرمز',
          cell: ({ getValue }) => <span dir="ltr">{getValue()}</span>,
        }),
        settingColumnHelper.accessor('minQuantity', {
          id: 'minQuantity',
          header: 'الحد الأدنى',
          cell: ({ getValue }) => formatNumber(getValue(), { maxFractionDigits: 3 }),
        }),
        settingColumnHelper.accessor('maxQuantity', {
          id: 'maxQuantity',
          header: 'الحد الأعلى',
          cell: ({ getValue }) => formatNumber(getValue(), { maxFractionDigits: 3 }),
        }),
        settingColumnHelper.accessor('status', {
          header: 'الحالة',
          cell: ({ row }) => <StatusBadge entity="record" status={row.original.status} />,
        }),
        ...(canManage
          ? [
              settingColumnHelper.display({
                id: 'actions',
                header: 'إجراءات',
                cell: ({ row }) => (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`تعديل إعداد ${row.original.materialNameAr}`}
                    onClick={() => openEdit(row.original)}
                  >
                    <IconEdit aria-hidden />
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [canManage, openEdit],
  )

  const data = settingsQuery.data
  const totalItems = data?.totalItems ?? 0
  const totalPages =
    data?.pageSize !== undefined && data?.pageSize !== 0
      ? Math.max(Math.ceil(totalItems / data.pageSize), 1)
      : 1

  return (
    <div className="min-w-0">
      <ContentCard
        title="إعدادات المواد"
        description="الحد الأدنى والحد الأعلى لمخزون كل مادة في هذا المستودع. تُدار الإضافات والتعديلات في نافذة منفصلة."
      >
        <DataTableServer
          columns={columns}
          data={pageRows(settingsQuery.data, settingsQuery.isError)}
          isLoading={settingsQuery.isLoading}
          isFetching={settingsQuery.isFetching}
          isError={settingsQuery.isError}
          onRetry={() => void settingsQuery.refetch()}
          errorTitle="تعذّر تحميل إعدادات المواد"
          errorMessage="تعذّر جلب إعدادات المواد. حاول مرة أخرى."
          emptyTitle="لا توجد إعدادات مواد"
          emptyDescription="لم يتم العثور على إعدادات مواد تطابق معايير البحث الحالية."
          emptyAction={
            canManage ? (
              <Button type="button" onClick={openCreate}>
                إضافة إعداد
              </Button>
            ) : undefined
          }
          page={currentPage}
          pageSize={pageSize}
          totalCount={totalItems}
          totalPages={totalPages}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          searchQuery={search}
          onSearchChange={handleSearchChange}
          searchPlaceholder="ابحث باسم المادة أو كودها..."
        />
      </ContentCard>
      <WarehouseMaterialSettingsEditor
        warehouseId={warehouseId}
        settings={settingsQuery.data?.items ?? []}
        setting={editorSetting}
        open={isEditorOpen}
        onOpenChange={closeEditor}
        canManage={canManage}
      />
    </div>
  )
}
