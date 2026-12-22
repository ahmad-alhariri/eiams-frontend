import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { errJson, okJson } from '@/test/msw/envelope'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PropsWithChildren } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, http } from 'msw'

import { server } from '@/test/msw/server'
import type { AuditLogDetail } from '@/modules/audit/types/audit.api-types'

import AuditLogExplorerPage from '../pages/audit-log-explorer-page'

const activeScope = vi.hoisted(() => ({
  key: { kind: 'enterprise' as const } as { kind: 'enterprise' } | undefined,
}))

vi.mock('@/modules/auth/hooks/use-active-scope-context', () => ({
  useActiveScopeContext: () => ({ activeScopeCacheKey: activeScope.key }),
}))

const API_BASE_URL = '/api/v1'
const AUDIT_LOG_ID = '11111111-1111-4111-8111-111111111111'

/** The LIVE detail (`AuditLogDetailsResponse`). */
function detail(overrides: Partial<AuditLogDetail> = {}): AuditLogDetail {
  return {
    id: AUDIT_LOG_ID,
    operationId: '22222222-2222-4222-8222-222222222222',
    requestId: '5b3a5b4a-6f0e-4c0a-9a3a-9d1f0f6c2b11',
    userId: '44444444-4444-4444-8444-444444444444',
    entityType: 'WarehouseDocument',
    entityId: '33333333-3333-4333-8333-333333333333',
    aggregateType: null,
    aggregateId: null,
    action: 'Update',
    commandName: 'PostDocumentCommand',
    summary: 'تم تحديث السند.',
    isSummaryRedacted: false,
    summaryRedactionReason: null,
    ipAddress: '::1',
    createdAtUtc: '2026-08-20T10:00:00.000Z',
    entries: [],
    actionDisplayAr: 'تعديل',
    actionDisplayEn: 'Update',
    entityTypeDisplayAr: 'مستند مستودعي',
    entityTypeDisplayEn: 'WarehouseDocument',
    ...overrides,
  }
}

function createWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return function QueryWrapper({ children }: PropsWithChildren) {
    return (
      <MemoryRouter initialEntries={[`/audit?auditLogId=${AUDIT_LOG_ID}`]}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </MemoryRouter>
    )
  }
}

afterEach(() => {
  activeScope.key = { kind: 'enterprise' }
})

describe('AuditDetail', () => {
  it('renders the audit operation header and a server-redacted entry as the fixed placeholder', async () => {
    const auditLog = detail({
      entries: [
        {
          id: 'visible-entry',
          fieldName: 'totalAmount',
          oldValue: '1200.00',
          newValue: '1500.00',
          isRedacted: false,
          redactionReason: null,
          fieldDisplayAr: 'المبلغ الإجمالي',
          fieldDisplayEn: 'Total Amount',
        },
        {
          id: 'redacted-entry',
          fieldName: 'supplierContractNo',
          oldValue: 'CONF-9981',
          newValue: 'CONF-9982',
          isRedacted: true,
          redactionReason: 'CONFIDENTIAL_CREDENTIAL',
          fieldDisplayAr: 'supplierContractNo',
          fieldDisplayEn: 'supplierContractNo',
        },
      ],
    })

    server.use(http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(auditLog)))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تفاصيل سجل التدقيق' })).toBeInTheDocument()
    expect(await screen.findByText('تم تحديث السند.')).toBeInTheDocument()
    expect(screen.getByText('تعديل')).toBeInTheDocument()

    // Non-redacted diff shows the real values (LTR data).
    expect(screen.getByText('1200.00')).toBeInTheDocument()
    expect(screen.getByText('1500.00')).toBeInTheDocument()

    // Redacted entry MUST show the fixed placeholder, never the raw contract value.
    expect(screen.getAllByText('قيمة محجوبة').length).toBeGreaterThan(0)
    expect(screen.queryByText('CONF-9981')).not.toBeInTheDocument()
    expect(screen.queryByText('CONF-9982')).not.toBeInTheDocument()
    expect(screen.getByText('القيمة محجوبة لارتباطها ببيانات اعتماد سرية.')).toHaveClass(
      'text-warning',
    )

    // eiams-frontend-050j / 919b. The field is `createdAtUtc` — the CREATION
    // time — so the detail must not label it as an event time.
    expect(screen.getByText('تاريخ الإنشاء')).toBeInTheDocument()
    expect(screen.queryByText('وقت الحدث')).not.toBeInTheDocument()
  })

  it('never renders a redacted value even when the server leaks one', async () => {
    const auditLog = detail({
      entries: [
        {
          id: 'redacted-entry',
          fieldName: 'passwordHash',
          oldValue: 'old secret',
          newValue: 'new secret',
          isRedacted: true,
          redactionReason: 'CONFIDENTIAL_CREDENTIAL',
          fieldDisplayAr: 'passwordHash',
          fieldDisplayEn: 'passwordHash',
        },
      ],
    })

    server.use(http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(auditLog)))

    const { container } = render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تفاصيل سجل التدقيق' })).toBeInTheDocument()
    expect(await screen.findByText('passwordHash')).toBeInTheDocument()
    expect(screen.getAllByText('قيمة محجوبة').length).toBeGreaterThan(0)
    expect(container.textContent).not.toContain('old secret')
    expect(container.textContent).not.toContain('new secret')
  })

  it('renders an actionable Arabic error state when the detail request fails', async () => {
    server.use(
      http.get(
        `${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`,
        () => new HttpResponse(null, { status: 500 }),
      ),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByRole('heading', { name: 'تعذّر تحميل تفاصيل سجل التدقيق' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'إعادة المحاولة' })).toBeInTheDocument()
  })

  /**
   * The audit READ path's mapped errors (`Domain/AuditLogs/AuditLogErrors.cs`):
   * both 403s and the 404, with the Arabic copy the shared table owns. The
   * detail surface used to show only its static generic sentence.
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
    'renders the shared Arabic copy for the detail error $code ($status)',
    async ({ code, status, title, detail }) => {
      server.use(
        http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => errJson(status, { code })),
      )

      render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

      expect(await screen.findByText(title, { exact: false })).toBeInTheDocument()
      if (detail !== null) {
        expect(screen.getByText(detail, { exact: false })).toBeInTheDocument()
      }
    },
  )

  // The generic fallback for a code the shared table does not map: the
  // normalizer's per-status Arabic, never the raw code or English wire text.
  it('keeps the generic fallback for an unmapped audit detail error', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () =>
        errJson(500, { code: 'AUDIT_LOGS_FUTURE_CODE' }),
      ),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(
      await screen.findByText('تعذر إتمام العملية حالياً.', { exact: false }),
    ).toBeInTheDocument()
    expect(screen.queryByText(/AUDIT_LOGS_FUTURE_CODE/u)).not.toBeInTheDocument()
  })

  it('offers a back link that returns to the immutable audit list', async () => {
    const auditLog = detail({
      entries: [
        {
          id: 'visible-entry',
          fieldName: 'note',
          oldValue: 'قديم',
          newValue: 'جديد',
          isRedacted: false,
          redactionReason: null,
          fieldDisplayAr: 'ملاحظة',
          fieldDisplayEn: 'Note',
        },
      ],
    })
    server.use(http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(auditLog)))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByRole('heading', { name: 'تفاصيل سجل التدقيق' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'العودة إلى السجل' })).toBeInTheDocument()
  })

  it('shows the full affected-entity and user ids with a copy affordance', async () => {
    const user = userEvent.setup()
    const auditLog = detail()
    server.use(http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(auditLog)))

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    // The detail surface shows the WHOLE identifier, not the 8-char table
    // abbreviation, and keeps it readable via `title`.
    const entityId = await screen.findByText(auditLog.entityId)
    expect(entityId).toHaveAttribute('title', auditLog.entityId)
    const userId = screen.getByText(auditLog.userId as string)
    expect(userId).toHaveAttribute('title', auditLog.userId)

    // The copy affordance is a real, named button and copies the full value.
    await user.click(screen.getByRole('button', { name: 'نسخ معرّف السجل' }))
    expect(await screen.findByText('تم النسخ')).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(auditLog.entityId)

    await user.click(screen.getByRole('button', { name: 'نسخ معرّف المستخدم' }))
    expect(await navigator.clipboard.readText()).toBe(auditLog.userId)
  })

  it('renders a JSON summary as labelled key/value rows instead of raw JSON', async () => {
    const summary =
      '{"document_id":"33333333-3333-4333-8333-333333333333","warehouse_name":"المستودع الرئيسي","line_count":2}'
    server.use(
      http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(detail({ summary }))),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('ملخص العملية')).toBeInTheDocument()
    expect(screen.getByText('document_id')).toBeInTheDocument()
    expect(screen.getByText('warehouse_name')).toBeInTheDocument()
    expect(screen.getByText('المستودع الرئيسي')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    // The raw JSON blob (English keys and braces as one string) is gone.
    expect(screen.queryByText(summary)).not.toBeInTheDocument()
  })

  it('keeps a plain-text summary readable as text', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () =>
        okJson(detail({ summary: 'تم ترحيل السند بعد اعتماد المدير.' })),
      ),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('تم ترحيل السند بعد اعتماد المدير.')).toBeInTheDocument()
  })

  it('shows the Arabic reason for a server-redacted summary and never the withheld value', async () => {
    const withheldSummary = 'SENTINEL-WITHHELD-SUMMARY-CONTENT'
    const auditLog = detail({
      summary: withheldSummary,
      isSummaryRedacted: true,
      summaryRedactionReason: 'SENSITIVE_SUMMARY',
    })
    server.use(http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () => okJson(auditLog)))

    const { container } = render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('الملخص محجوب لاحتوائه على بيانات حساسة.')).toBeInTheDocument()
    // Even when the server leaks the summary it withheld, the value is never rendered.
    expect(screen.queryByText(withheldSummary)).not.toBeInTheDocument()
    expect(container.textContent).not.toContain(withheldSummary)
    // The raw reason CODE stays internal, like the entry reason codes.
    expect(screen.queryByText('SENSITIVE_SUMMARY')).not.toBeInTheDocument()
  })

  it('falls back to the fixed Arabic sentence for an unknown summary reason', async () => {
    server.use(
      http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () =>
        okJson(
          detail({
            summary: null,
            isSummaryRedacted: true,
            summaryRedactionReason: 'FUTURE_SUMMARY_REASON',
          }),
        ),
      ),
    )

    render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

    expect(await screen.findByText('الملخص محجوب وفق سياسة التدقيق.')).toBeInTheDocument()
    expect(screen.queryByText('FUTURE_SUMMARY_REASON')).not.toBeInTheDocument()
  })

  // FQ18 F-02. A plain object lookup also reads inherited keys, so `constructor`
  // used to resolve to Object's function instead of the Arabic fallback.
  it.each(['constructor', 'toString', 'hasOwnProperty'])(
    'falls back to the fixed Arabic sentence for the inherited key %s',
    async (reason) => {
      server.use(
        http.get(`${API_BASE_URL}/audit-logs/${AUDIT_LOG_ID}`, () =>
          okJson(
            detail({
              summary: null,
              isSummaryRedacted: true,
              summaryRedactionReason: reason,
            }),
          ),
        ),
      )

      render(<AuditLogExplorerPage />, { wrapper: createWrapper() })

      expect(await screen.findByText('الملخص محجوب وفق سياسة التدقيق.')).toBeInTheDocument()
      expect(screen.queryByText(reason)).not.toBeInTheDocument()
    },
  )
})
