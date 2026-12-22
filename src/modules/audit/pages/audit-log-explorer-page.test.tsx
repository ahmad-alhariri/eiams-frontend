import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { errJson, okJson, okPageJson } from '@/test/msw/envelope'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { Link, MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import { server } from '@/test/msw/server'
import type { AuditLogDetail, AuditLogHeader } from '@/modules/audit/types/audit.api-types'
import { formatDateTime } from '@/shared/utils/format'
import { formatArabicDate } from '@/shared/ui/calendar-utils'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

import AuditLogExplorerPage from './audit-log-explorer-page'

const API_BASE_URL = '/api/v1'

/** The LIVE list row (`AuditLogListItemResponse`). */
const HEADER: AuditLogHeader = {
  id: '00000000-0000-4000-8000-0000000000c8',
  operationId: '00000000-0000-4000-8000-0000000000c9',
  requestId: '5b3a5b4a-6f0e-4c0a-9a3a-9d1f0f6c2b11',
  userId: '44444444-4444-4444-8444-444444444444',
  entityType: 'WarehouseDocument',
  entityId: '00000000-0000-4000-8000-0000000000ca',
  aggregateType: null,
  aggregateId: null,
  action: 'Update',
  commandName: 'PostDocumentCommand',
  createdAtUtc: '2026-08-20T10:00:00.000Z',
  actionDisplayAr: 'تعديل',
  actionDisplayEn: 'Update',
  entityTypeDisplayAr: 'مستند مستودعي',
  entityTypeDisplayEn: 'WarehouseDocument',
}

function createWrapper(options: { retry?: false; initialEntries?: string[] } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: options.retry === false ? false : 1 } },
  })

  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={options.initialEntries ?? ['/']}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('AuditLogExplorerPage', () => {
  it('renders immutable Arabic audit headers with fixed server chronology and a detail link', async () => {
    let requestQuery: Record<string, string> | undefined
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requestQuery = Object.fromEntries(new URL(request.url).searchParams)
        return okPageJson([HEADER], { page: 1, pageSize: 20, totalCount: 11, totalPages: 2 })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { level: 1, name: 'سجل التدقيق' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('تعديل')).toBeInTheDocument()
    expect(screen.getByText('00000000…')).toBeInTheDocument()
    expect(screen.getByText('44444444…')).toBeInTheDocument()
    expect(screen.getByText('PostDocumentCommand')).toBeInTheDocument()
    // The row is named by what it shows, not by a truncated audit log id.
    expect(
      screen.getByRole('link', {
        name: `عرض تفاصيل سجل التدقيق: تعديل — WarehouseDocument ${HEADER.entityId} — ${formatDateTime(HEADER.createdAtUtc)}`,
      }),
    ).toHaveAttribute('href', `/audit?auditLogId=${HEADER.id}`)
    // The wire page is ONE-based; the snapshot's `pageIndex` is never sent.
    expect(requestQuery).toMatchObject({ page: '1', pageSize: '10' })
    expect(requestQuery).not.toHaveProperty('pageIndex')
    expect(requestQuery).not.toHaveProperty('sortBy')
    expect(requestQuery).not.toHaveProperty('sortDirection')
  })

  it('gives every row a distinct accessible name built from what the row shows', async () => {
    const second: AuditLogHeader = {
      ...HEADER,
      id: '00000000-0000-4000-8000-0000000000d9',
      action: 'Authenticate',
      actionDisplayAr: 'تسجيل دخول',
      entityType: 'User',
      entityId: '44444444-4444-4444-8444-444444444444',
      createdAtUtc: '2026-08-21T11:30:00.000Z',
    }
    server.use(http.get(`${API_BASE_URL}/audit-logs`, () => okPageJson([HEADER, second])))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    const first = await screen.findByRole('link', { name: /تعديل/u })
    const other = await screen.findByRole('link', { name: /تسجيل دخول/u })

    expect(first).toHaveAccessibleName(
      `عرض تفاصيل سجل التدقيق: تعديل — WarehouseDocument ${HEADER.entityId} — ${formatDateTime(HEADER.createdAtUtc)}`,
    )
    expect(other).toHaveAccessibleName(
      `عرض تفاصيل سجل التدقيق: تسجيل دخول — User ${second.entityId} — ${formatDateTime(second.createdAtUtc)}`,
    )
    expect(first.getAttribute('aria-label')).not.toBe(other.getAttribute('aria-label'))
  })

  it('renders an unratified action as its raw contract code instead of guessing an Arabic label', async () => {
    const auditLog: AuditLogHeader = { ...HEADER, action: 'ResetSession', actionDisplayAr: null }
    server.use(http.get(`${API_BASE_URL}/audit-logs`, () => okPageJson([auditLog])))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('ResetSession')).toHaveClass('text-muted-foreground')
    expect(screen.queryByText('إعادة تعيين الجلسة')).not.toBeInTheDocument()
  })

  it('forwards only supported server filters and resets pagination after a filter change', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER], {
          page: 1,
          pageSize: 20,
          totalCount: 21,
          totalPages: 3,
        })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    expect(document.querySelector('input[type="datetime-local"]')).toBeNull()
    expect(screen.getByRole('button', { name: 'من تاريخ الإنشاء' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requests.at(-1)?.['page']).toBe('2'))

    fireEvent.change(screen.getByLabelText('تصفية حسب نوع السجل'), {
      target: { value: 'WarehouseDocument' },
    })
    fireEvent.change(screen.getByLabelText('تصفية حسب معرّف السجل'), {
      target: { value: '11111111-1111-4111-8111-111111111111' },
    })
    const today = new Date()
    const postedOn = new Date(today.getFullYear(), today.getMonth(), 1)
    const toOn = new Date(today.getFullYear(), today.getMonth(), 2)
    await user.click(screen.getByRole('button', { name: 'من تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(postedOn) }))
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(toOn) }))

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        entityType: 'WarehouseDocument',
        entityId: '11111111-1111-4111-8111-111111111111',
        fromUtc: postedOn.toISOString(),
        // The server range is half-open, so the picked upper day is sent as
        // its local end-of-day, never as that day's midnight.
        toUtc: new Date(
          toOn.getFullYear(),
          toOn.getMonth(),
          toOn.getDate(),
          23,
          59,
          59,
          999,
        ).toISOString(),
      }),
    )
    // The names the backend does not bind must never reach the wire.
    expect(requests.at(-1)).not.toHaveProperty('pageIndex')
    expect(requests.at(-1)).not.toHaveProperty('dateFrom')
    expect(requests.at(-1)).not.toHaveProperty('dateTo')
  })

  // FQ18. `entityId` binds to a .NET `Guid?` (`GetAuditLogsController.cs:15`),
  // so every partial keystroke the field used to send answered 400. The list
  // is held while the text is not a full identifier, and the unfiltered rows
  // are never presented as matches for it.
  it('holds the list while the entity id is not a full UUID and never sends the partial text', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')
    const requestsBeforeTyping = requests.length

    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    await user.type(entityIdInput, '11111111')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('أدخل معرّف السجل كاملًا بصيغة UUID (8-4-4-4-12) غير فارغ.')
    expect(entityIdInput).toHaveAttribute('aria-invalid', 'true')
    expect(entityIdInput).toHaveAttribute('aria-describedby', alert.id)

    // Nothing reached the wire, and the unfiltered rows are not shown as if
    // they matched the typed id.
    expect(requests).toHaveLength(requestsBeforeTyping)
    expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'معرّف السجل غير مكتمل' })).toBeInTheDocument()

    await user.type(entityIdInput, '-1111-4111-8111-111111111111')

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        entityId: '11111111-1111-4111-8111-111111111111',
      }),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('trims the entity id and accepts the backend non-versioned GUID shape', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    // A .NET `Guid` is a 128-bit value: the seeded ids carry version nibble 0
    // and variant bits 0, which `z.uuid()` would reject.
    fireEvent.change(screen.getByLabelText('تصفية حسب معرّف السجل'), {
      target: { value: '  00000000-0000-0000-0000-000000000001  ' },
    })

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        entityId: '00000000-0000-0000-0000-000000000001',
      }),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // FQ18 F-01. `isUuidLike` is shape-only, so the empty Guid passed it and was
  // sent; the backend refuses `Guid.Empty` (`AreGlobalFiltersValid`) and the
  // resulting 400 was pinned on the entity type. It is now rejected locally.
  it('rejects the empty GUID entity id locally and never blames the entity type', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        requests.push(query)
        // Emulate the backend: `Guid.Empty` is answered with FilterInvalid.
        return query['entityId'] === '00000000-0000-0000-0000-000000000000'
          ? errJson(400, { code: 'AUDIT_LOGS_FILTER_INVALID' })
          : okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })
    await screen.findByText('تعديل')

    // A type is applied first, so a misattributed 400 would surface on it.
    fireEvent.change(screen.getByLabelText('تصفية حسب نوع السجل'), {
      target: { value: 'WarehouseDocument' },
    })
    await waitFor(
      () => expect(requests.at(-1)).toMatchObject({ entityType: 'WarehouseDocument' }),
      { timeout: 2_000 },
    )
    const requestsBeforeTyping = requests.length

    fireEvent.change(screen.getByLabelText('تصفية حسب معرّف السجل'), {
      target: { value: '  00000000-0000-0000-0000-000000000000  ' },
    })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('أدخل معرّف السجل كاملًا بصيغة UUID (8-4-4-4-12) غير فارغ.')
    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    expect(entityIdInput).toHaveAttribute('aria-invalid', 'true')
    expect(entityIdInput).toHaveAttribute('aria-describedby', alert.id)

    // The empty Guid never reached the wire, the list is held (no stale rows),
    // and the entity type is not blamed for it.
    expect(requests).toHaveLength(requestsBeforeTyping)
    expect(requests.every((query) => query['entityId'] === undefined)).toBe(true)
    expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()
    expect(screen.getByLabelText('تصفية حسب نوع السجل')).not.toHaveAttribute('aria-invalid')
    expect(
      screen.queryByText(
        'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.',
      ),
    ).not.toBeInTheDocument()
  })

  it('shows loading without stale rows or totals when replacing a complete entity id', async () => {
    const firstId = HEADER.entityId
    const secondId = '11111111-1111-4111-8111-111111111111'
    const requests: (string | null)[] = []
    let release = () => {}
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, async ({ request }) => {
        const entityId = new URL(request.url).searchParams.get('entityId')
        requests.push(entityId)
        if (entityId === secondId) {
          await pending
          return okPageJson([])
        }
        return okPageJson([HEADER], { page: 1, pageSize: 10, totalCount: 21, totalPages: 3 })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByRole('link', { name: /تعديل/u })
    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    fireEvent.change(entityIdInput, { target: { value: firstId } })
    await waitFor(() => expect(requests.at(-1)).toBe(firstId))
    expect(await screen.findByText('عرض ١–١٠ من ٢١')).toBeInTheDocument()
    expect(screen.getByText('صفحة ١ من ٣')).toBeInTheDocument()

    try {
      fireEvent.change(entityIdInput, { target: { value: secondId } })
      await waitFor(() => expect(requests.at(-1)).toBe(secondId))
      expect(screen.getByRole('status', { name: 'جاري تحميل الجدول...' })).toBeInTheDocument()
      expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()
      expect(screen.queryByText('عرض ١–١٠ من ٢١')).not.toBeInTheDocument()
      expect(screen.queryByText('صفحة ١ من ٣')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('heading', { name: 'لا توجد عمليات تدقيق' }),
      ).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      release()
    }

    expect(await screen.findByRole('heading', { name: 'لا توجد عمليات تدقيق' })).toBeInTheDocument()
    expect(
      screen.getByText('لم يتم العثور على عمليات تطابق عوامل التصفية الحالية ضمن نطاق العمل.'),
    ).toBeInTheDocument()
  })

  it('removes the entity id filter when the field is cleared and resets to the first page', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        requests.push(query)
        // Emulate the server's exact-id filter: the filtered request has no match.
        return query['entityId'] !== undefined
          ? okPageJson([])
          : okPageJson([HEADER], { page: 1, pageSize: 20, totalCount: 21, totalPages: 3 })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    await user.click(screen.getByRole('button', { name: 'الصفحة التالية' }))
    await waitFor(() => expect(requests.at(-1)?.['page']).toBe('2'))

    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    await user.type(entityIdInput, '11111111-1111-4111-8111-111111111111')
    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        page: '1',
        entityId: '11111111-1111-4111-8111-111111111111',
      }),
    )

    expect(await screen.findByRole('heading', { name: 'لا توجد عمليات تدقيق' })).toBeInTheDocument()
    fireEvent.change(entityIdInput, { target: { value: '' } })
    // The filter is gone: the unfiltered first page is shown again on page 1.
    expect(await screen.findByText('تعديل')).toBeInTheDocument()
    expect(screen.getByText('صفحة ١ من ٣')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // FQ18 M1. The backend only binds `entityType` values from
  // `KnownAuditEntityTypes` and the FE has no canonical mirror of that list, so
  // nothing is guessed here: the input is debounced, sent trimmed, and a server
  // 400 is surfaced on the field instead of leaving the list looking like it
  // matched.
  it('debounces the entity type and never shows old rows while the value is still being typed', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')
    const requestsBeforeTyping = requests.length

    const entityTypeInput = screen.getByLabelText('تصفية حسب نوع السجل')
    fireEvent.change(entityTypeInput, { target: { value: 'Ware' } })
    fireEvent.change(entityTypeInput, { target: { value: 'WarehouseDocument' } })

    // The half-typed value never reaches the wire, and the previous rows are
    // not presented as matches for the text now in the field.
    expect(requests).toHaveLength(requestsBeforeTyping)
    expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()

    await waitFor(
      () => expect(requests.at(-1)).toMatchObject({ entityType: 'WarehouseDocument' }),
      { timeout: 2_000 },
    )
    // ONE request for the settled value, not one per keystroke.
    expect(requests).toHaveLength(requestsBeforeTyping + 1)
    expect(await screen.findByText('تعديل')).toBeInTheDocument()
  })

  // FQ18-ENTITYTYPE-INLINE-ERROR. The REAL 400 for an unknown `entityType` is
  // `VALIDATION_GENERAL`, not `AUDIT_LOGS_FILTER_INVALID`: the EntityType rule
  // in `GetAuditLogsQueryValidator` runs in the ValidationDecorator BEFORE the
  // handler's `AreGlobalFiltersValid`, and a validation failure is wrapped as
  // `ValidationError` (`Validation.General` → `VALIDATION_GENERAL`) with its
  // failures under `details.errors`, each carrying the FluentValidation
  // `PropertyName` in `field` (`EntityType`).
  it('maps the server VALIDATION_GENERAL EntityType field failure to an inline Arabic message without stale rows', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        requests.push(query)
        return query['entityType'] === undefined
          ? okPageJson([HEADER], { page: 1, pageSize: 10, totalCount: 21, totalPages: 3 })
          : errJson(400, {
              code: 'VALIDATION_GENERAL',
              message: 'One or more validation errors occurred.',
              details: {
                errors: [
                  {
                    code: 'PredicateValidator',
                    description: 'نوع الكيان المحدد غير معروف أو غير صالح.',
                    type: 'Problem',
                    details: null,
                    field: 'EntityType',
                  },
                ],
              },
            })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })
    await screen.findByText('تعديل')

    fireEvent.change(screen.getByLabelText('تصفية حسب نوع السجل'), {
      target: { value: 'NotAnEntityType' },
    })

    const message = await screen.findByText(
      'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.',
      undefined,
      { timeout: 2_000 },
    )
    const input = screen.getByLabelText('تصفية حسب نوع السجل')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', message.id)
    expect(requests.at(-1)).toMatchObject({ entityType: 'NotAnEntityType' })
    expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()
    expect(screen.queryByText('عرض ١–١٠ من ٢١')).not.toBeInTheDocument()
  })

  it('keeps the table alert and does not blame the entity type when the validation failure names another field', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        // Emulates the generic validation failure of ANOTHER field while a type
        // is applied; the point is attribution, not how search got too long.
        return query['entityType'] === undefined
          ? okPageJson([HEADER])
          : errJson(400, {
              code: 'VALIDATION_GENERAL',
              message: 'One or more validation errors occurred.',
              details: {
                errors: [
                  {
                    code: 'MaximumLengthValidator',
                    description: 'The length of Search must be 200 characters or fewer.',
                    type: 'Problem',
                    details: null,
                    field: 'Search',
                  },
                ],
              },
            })
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })
    await screen.findByText('تعديل')

    const input = screen.getByLabelText('تصفية حسب نوع السجل')
    fireEvent.change(input, { target: { value: 'WarehouseDocument' } })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل سجل التدقيق' }, { timeout: 2_000 }),
    ).toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(
      screen.queryByText(
        'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.',
      ),
    ).not.toBeInTheDocument()
  })

  it('clears the inline entity-type error when a valid type returns rows', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        return query['entityType'] === 'NotAnEntityType'
          ? errJson(400, {
              code: 'VALIDATION_GENERAL',
              details: {
                errors: [
                  {
                    code: 'PredicateValidator',
                    description: 'نوع الكيان المحدد غير معروف أو غير صالح.',
                    type: 'Problem',
                    details: null,
                    field: 'EntityType',
                  },
                ],
              },
            })
          : okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })
    await screen.findByText('تعديل')

    const input = screen.getByLabelText('تصفية حسب نوع السجل')
    fireEvent.change(input, { target: { value: 'NotAnEntityType' } })
    await screen.findByText(
      'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.',
      undefined,
      { timeout: 2_000 },
    )
    expect(input).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(input, { target: { value: 'WarehouseDocument' } })

    await waitFor(() => expect(input).not.toHaveAttribute('aria-invalid'), { timeout: 2_000 })
    expect(
      screen.queryByText(
        'نوع السجل غير معروف لدى الخادم. أدخل اسمًا قياسيًا من أنواع السجلات المعتمدة.',
      ),
    ).not.toBeInTheDocument()
    expect(await screen.findByText('تعديل')).toBeInTheDocument()
  })

  it('uses the shared debounced visible-text search without adding client sorting', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')
    await user.type(screen.getByRole('searchbox', { name: 'بحث' }), 'السند')

    await waitFor(() => expect(requests.at(-1)?.['search']).toBe('السند'))
    expect(
      screen.queryByRole('button', { name: /^(تاريخ الإنشاء|الإجراء|السجل المتأثر)$/ }),
    ).not.toBeInTheDocument()
  })

  // FQ18 M11. `AuditLogQuerySupport.AreGlobalFiltersValid` refuses a search
  // whose trimmed length is zero, so a whitespace-only query is answered 400.
  it('omits a whitespace-only search from the request while keeping the text in the input', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    const searchbox = screen.getByRole('searchbox', { name: 'بحث' })
    await user.type(searchbox, '   ')

    // The shared search input debounces 300ms; give it that window to settle.
    await new Promise((resolve) => setTimeout(resolve, 350))
    // The raw text stays in the input, but nothing was put on the wire.
    expect(searchbox).toHaveValue('   ')
    expect(requests.every((query) => !('search' in query))).toBe(true)

    await user.clear(searchbox)
    await user.type(searchbox, 'السند')
    await waitFor(() => expect(requests.at(-1)?.['search']).toBe('السند'))
  })

  it('renders accessible Arabic error and empty states and retries the immutable list read', async () => {
    let attempts = 0
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, () => {
        attempts += 1
        return attempts === 1 ? new HttpResponse(null, { status: 500 }) : okPageJson([])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل سجل التدقيق' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }))
    expect(await screen.findByRole('heading', { name: 'لا توجد عمليات تدقيق' })).toBeInTheDocument()
    expect(attempts).toBe(2)
  })

  /**
   * The audit READ path's mapped errors (`Domain/AuditLogs/AuditLogErrors.cs`):
   * both 403s and the 404, with the Arabic copy the shared table owns. The
   * list surface used to show only its static generic sentence.
   */
  const MAPPED_AUDIT_ERRORS = [
    {
      code: 'AUDIT_LOGS_UNAUTHORIZED',
      status: 403,
      title: 'لا تملك صلاحية عرض سجلات التدقيق.',
      detail: null,
    },
    {
      code: 'AUDIT_LOGS_NO_SCOPE_ASSIGNED',
      status: 403,
      title: 'ليس لديك نطاق صلاحية نشط لعرض سجلات التدقيق.',
      detail: 'تواصل مع مسؤول النظام لإسناد نطاق لك.',
    },
    {
      code: 'AUDIT_LOGS_NOT_FOUND',
      status: 404,
      title: 'لم يتم العثور على سجل التدقيق.',
      detail: null,
    },
  ] as const

  // FQ18 F-03. The shared AUDIT_LOGS_* copy was defined but never rendered.
  it.each(MAPPED_AUDIT_ERRORS)(
    'renders the shared Arabic copy for the list error $code ($status)',
    async ({ code, status, title, detail }) => {
      server.use(http.get(`${API_BASE_URL}/audit-logs`, () => errJson(status, { code })))

      render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })

      expect(await screen.findByText(title, { exact: false })).toBeInTheDocument()
      if (detail !== null) {
        expect(screen.getByText(detail, { exact: false })).toBeInTheDocument()
      }
    },
  )

  // The generic fallback for a code the shared table does not map: the
  // normalizer's per-status Arabic, never the raw code or English wire text.
  it('keeps the generic fallback for an unmapped audit list error', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, () =>
        errJson(400, { code: 'AUDIT_LOGS_FUTURE_CODE' }),
      ),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper({ retry: false }) })

    expect(await screen.findByText('تعذر تنفيذ الطلب. راجع البيانات المدخلة.')).toBeInTheDocument()
    expect(screen.queryByText(/AUDIT_LOGS_FUTURE_CODE/u)).not.toBeInTheDocument()
  })

  // eiams-frontend-er89 / am5m. The server refuses a half-filled range
  // (`DateRangeLimits.IsValid`) with a 400 the list cannot explain, and the
  // explorer used to send it while the user was still filling the other bound.
  it('never sends a half-filled date range and names the missing bound inline', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    const today = new Date()
    const postedOn = new Date(today.getFullYear(), today.getMonth(), 1)
    await user.click(screen.getByRole('button', { name: 'من تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(postedOn) }))

    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(requests.every((query) => !('fromUtc' in query) && !('toUtc' in query))).toBe(true)

    // The Arabic message sits on the filter the user still has to fill.
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('حدّد «من تاريخ الإنشاء» و«إلى تاريخ الإنشاء» معًا.')
    expect(screen.getByRole('button', { name: 'إلى تاريخ الإنشاء' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(screen.getByRole('button', { name: /^من تاريخ الإنشاء/ })).not.toHaveAttribute(
      'aria-invalid',
    )
  })

  it('never sends an inverted date range and says which bound has to move', async () => {
    const user = userEvent.setup()
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    const today = new Date()
    const later = new Date(today.getFullYear(), today.getMonth(), 20)
    const earlier = new Date(today.getFullYear(), today.getMonth(), 10)
    await user.click(screen.getByRole('button', { name: 'من تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(later) }))
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(earlier) }))

    await waitFor(() => expect(requests.length).toBeGreaterThan(0))
    expect(requests.every((query) => !('fromUtc' in query) && !('toUtc' in query))).toBe(true)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('يجب أن يكون «إلى تاريخ الإنشاء» بعد «من تاريخ الإنشاء».')
    expect(screen.getByRole('button', { name: /إلى تاريخ الإنشاء/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })

  it('includes a record created at 10:00 on the picked «to» day by sending the local end-of-day as toUtc', async () => {
    const user = userEvent.setup()
    const today = new Date()
    const pickedDay = new Date(today.getFullYear(), today.getMonth(), 15)
    const atTenOnPickedDay = {
      ...HEADER,
      createdAtUtc: new Date(
        pickedDay.getFullYear(),
        pickedDay.getMonth(),
        pickedDay.getDate(),
        10,
      ).toISOString(),
    }
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        requests.push(query)
        // Emulate the server's half-open [fromUtc, toUtc) range filter.
        const rows = [atTenOnPickedDay].filter((row) => {
          const createdMs = Date.parse(row.createdAtUtc)
          return (
            (query['fromUtc'] === undefined || createdMs >= Date.parse(query['fromUtc'])) &&
            (query['toUtc'] === undefined || createdMs < Date.parse(query['toUtc']))
          )
        })
        return okPageJson(rows)
      }),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    await user.click(screen.getByRole('button', { name: 'من تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(pickedDay) }))
    await user.click(screen.getByRole('button', { name: 'إلى تاريخ الإنشاء' }))
    await user.click(screen.getByRole('button', { name: formatArabicDate(pickedDay) }))

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({
        fromUtc: pickedDay.toISOString(),
        toUtc: new Date(
          pickedDay.getFullYear(),
          pickedDay.getMonth(),
          pickedDay.getDate(),
          23,
          59,
          59,
          999,
        ).toISOString(),
      }),
    )
    // The 10:00 record is inside the sent range and reaches the page.
    expect(
      await screen.findByRole('link', {
        name: `عرض تفاصيل سجل التدقيق: تعديل — WarehouseDocument ${HEADER.entityId} — ${formatDateTime(atTenOnPickedDay.createdAtUtc)}`,
      }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  // eiams-frontend-050j / 919b. The column and the filters read `createdAtUtc`
  // — the CREATION time — so they must not claim to be an event time.
  it('labels the created-at column and both date filters with the creation-time wording', async () => {
    server.use(http.get(`${API_BASE_URL}/audit-logs`, () => okPageJson([HEADER])))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })
    await screen.findByText('تعديل')

    expect(screen.getByRole('columnheader', { name: 'تاريخ الإنشاء' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'من تاريخ الإنشاء' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إلى تاريخ الإنشاء' })).toBeInTheDocument()
    expect(screen.queryByText(/وقت الحدث|تاريخ الحدث/)).not.toBeInTheDocument()
  })

  // FQ18 M10. `?auditLogId=` used to be forwarded verbatim: arbitrary text
  // requested the non-GUID `/audit-logs/<text>` route and the empty Guid
  // requested a row that cannot exist.
  it.each(['not-a-uuid', '00000000-0000-0000-0000-000000000000'])(
    'never requests the audit detail for the invalid auditLogId %s',
    async (invalidId) => {
      const requests: string[] = []
      server.use(
        http.get(`${API_BASE_URL}/audit-logs`, () => {
          requests.push('list')
          return okPageJson([HEADER])
        }),
        http.get(`${API_BASE_URL}/audit-logs/:auditLogId`, ({ request }) => {
          requests.push(new URL(request.url).pathname)
          return errJson(404, { code: 'AUDIT_LOGS_NOT_FOUND' })
        }),
      )

      render(<AuditLogExplorerPage />, {
        wrapper: createWrapper({ initialEntries: [`/audit?auditLogId=${invalidId}`] }),
      })

      expect(
        await screen.findByRole('heading', { name: 'معرّف سجل التدقيق غير صالح' }),
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          'معرّف سجل التدقيق في الرابط غير صالح. استخدم معرّفًا بصيغة UUID (8-4-4-4-12) غير فارغ.',
        ),
      ).toBeInTheDocument()
      expect(requests).toEqual([])
    },
  )

  it('opens the detail for a valid auditLogId', async () => {
    const detail: AuditLogDetail = {
      ...HEADER,
      summary: null,
      isSummaryRedacted: false,
      summaryRedactionReason: null,
      ipAddress: '::1',
      entries: [],
    }
    const detailRequests: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs/:auditLogId`, ({ request }) => {
        detailRequests.push(new URL(request.url).pathname)
        return okJson(detail)
      }),
    )

    render(<AuditLogExplorerPage />, {
      wrapper: createWrapper({ initialEntries: [`/audit?auditLogId=${HEADER.id}`] }),
    })

    expect(await screen.findByRole('heading', { name: 'تفاصيل سجل التدقيق' })).toBeInTheDocument()
    expect(detailRequests).toEqual([`${API_BASE_URL}/audit-logs/${HEADER.id}`])
  })

  // FQ18-M3. A link into the explorer can carry its target as `?entityType=`
  // and `?entityId=`. Both seed the SAME scoped list state the filter fields
  // own, so the very first list read is already the target-filtered one — the
  // unfiltered list is never requested on the way — and the fields remain
  // ordinary editable/clearable filters.
  it('seeds the scoped list from a link and sends the target-filtered first request', async () => {
    const targetId = '11111111-1111-4111-8111-111111111111'
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([])
      }),
    )

    render(<AuditLogExplorerPage />, {
      wrapper: createWrapper({
        initialEntries: [`/audit?entityType=Asset&entityId=${targetId}`],
      }),
    })

    expect(await screen.findByRole('heading', { name: 'لا توجد عمليات تدقيق' })).toBeInTheDocument()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({
      page: '1',
      entityType: 'Asset',
      entityId: targetId,
    })

    const entityTypeInput = screen.getByLabelText('تصفية حسب نوع السجل')
    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    expect(entityTypeInput).toHaveValue('Asset')
    expect(entityIdInput).toHaveValue(targetId)

    // Clearing the linked id removes it from the wire; the type stays applied.
    fireEvent.change(entityIdInput, { target: { value: '' } })
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ entityType: 'Asset' }))
    expect(requests.at(-1)).not.toHaveProperty('entityId')

    // Editing the linked type is a normal debounced filter change.
    fireEvent.change(entityTypeInput, { target: { value: 'Custody' } })
    await waitFor(() => expect(requests.at(-1)).toMatchObject({ entityType: 'Custody' }), {
      timeout: 2_000,
    })

    // Clearing every filter returns to the plain unfiltered list.
    fireEvent.click(screen.getByRole('button', { name: 'مسح عوامل التصفية' }))
    await waitFor(() => {
      const last = requests.at(-1)!
      expect(last).not.toHaveProperty('entityType')
      expect(last).not.toHaveProperty('entityId')
    })
    expect(entityTypeInput).toHaveValue('')
    expect(entityIdInput).toHaveValue('')
  })

  it('handles an invalid linked entity id through the existing inline validation', async () => {
    const requests: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, () => {
        requests.push('list')
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, {
      wrapper: createWrapper({
        initialEntries: ['/audit?entityType=Asset&entityId=not-a-uuid'],
      }),
    })

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('أدخل معرّف السجل كاملًا بصيغة UUID (8-4-4-4-12) غير فارغ.')
    const entityIdInput = screen.getByLabelText('تصفية حسب معرّف السجل')
    expect(entityIdInput).toHaveValue('not-a-uuid')
    expect(entityIdInput).toHaveAttribute('aria-invalid', 'true')
    expect(entityIdInput).toHaveAttribute('aria-describedby', alert.id)
    expect(screen.getByRole('heading', { name: 'معرّف السجل غير مكتمل' })).toBeInTheDocument()
    // The bad link value is never sent and is not blamed on the entity type.
    expect(requests).toEqual([])
    expect(screen.queryByRole('link', { name: /تعديل/u })).not.toBeInTheDocument()
    expect(screen.getByLabelText('تصفية حسب نوع السجل')).not.toHaveAttribute('aria-invalid')
  })

  it('re-seeds the explorer when a new link context arrives on the same route', async () => {
    const user = userEvent.setup()
    const firstId = '11111111-1111-4111-8111-111111111111'
    const secondId = '22222222-2222-4222-8222-222222222222'
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([])
      }),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <MemoryRouter initialEntries={[`/audit?entityType=Asset&entityId=${firstId}`]}>
        <QueryClientProvider client={client}>
          <AuditLogExplorerPage />
          <Link to={`/audit?entityType=Asset&entityId=${secondId}`}>فتح أصل آخر</Link>
        </QueryClientProvider>
      </MemoryRouter>,
    )

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({ entityType: 'Asset', entityId: firstId }),
    )
    expect(requests).toHaveLength(1)

    await user.click(screen.getByRole('link', { name: 'فتح أصل آخر' }))

    await waitFor(() =>
      expect(requests.at(-1)).toMatchObject({ entityType: 'Asset', entityId: secondId }),
    )
    expect(screen.getByLabelText('تصفية حسب معرّف السجل')).toHaveValue(secondId)
    // Every read carried the target type; no unfiltered read slipped in
    // between the two links.
    expect(requests.every((query) => query['entityType'] === 'Asset')).toBe(true)
    expect(requests).toHaveLength(2)
  })

  it('keeps the plain /audit route unfiltered when no link context is present', async () => {
    const requests: Record<string, string>[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, ({ request }) => {
        requests.push(Object.fromEntries(new URL(request.url).searchParams))
        return okPageJson([HEADER])
      }),
    )

    render(<AuditLogExplorerPage />, {
      wrapper: createWrapper({ initialEntries: ['/audit'] }),
    })
    await screen.findByText('تعديل')

    expect(requests).toHaveLength(1)
    expect(requests[0]).not.toHaveProperty('entityType')
    expect(requests[0]).not.toHaveProperty('entityId')
    expect(screen.getByLabelText('تصفية حسب نوع السجل')).toHaveValue('')
    expect(screen.getByLabelText('تصفية حسب معرّف السجل')).toHaveValue('')
  })

  it('keeps auditLogId detail precedence when entity filter params are also present', async () => {
    const detail: AuditLogDetail = {
      ...HEADER,
      summary: null,
      isSummaryRedacted: false,
      summaryRedactionReason: null,
      ipAddress: '::1',
      entries: [],
    }
    const requests: string[] = []
    server.use(
      http.get(`${API_BASE_URL}/audit-logs`, () => {
        requests.push('list')
        return okPageJson([HEADER])
      }),
      http.get(`${API_BASE_URL}/audit-logs/:auditLogId`, ({ request }) => {
        requests.push(new URL(request.url).pathname)
        return okJson(detail)
      }),
    )

    render(<AuditLogExplorerPage />, {
      wrapper: createWrapper({
        initialEntries: [
          `/audit?auditLogId=${HEADER.id}&entityType=Asset&entityId=11111111-1111-4111-8111-111111111111`,
        ],
      }),
    })

    expect(await screen.findByRole('heading', { name: 'تفاصيل سجل التدقيق' })).toBeInTheDocument()
    expect(requests).toEqual([`${API_BASE_URL}/audit-logs/${HEADER.id}`])
  })
})
