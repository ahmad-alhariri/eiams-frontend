import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import {
  AttachmentPanel,
  type AttachmentPanelPolicy,
  type AttachmentPanelProps,
  type PendingAttachmentUpload,
} from '@/shared/documents/attachment-panel'
import type { DocumentAttachmentResponse } from '@/shared/documents/types/document-wire.types'
import { formatDate, formatDateTime, formatFileSize } from '@/shared/utils/format'

/**
 * The wire attachment record: `{ id, attachmentType, originalFilename, mimeType,
 * fileSize, uploadedAtUtc }`. The API serves no checksum, no uploader reference
 * and no download URL, so the row can only state name, size and upload instant.
 */
function makeAttachment(
  overrides: Partial<DocumentAttachmentResponse> = {},
): DocumentAttachmentResponse {
  return {
    id: 'att-1',
    attachmentType: 'SignedOriginal',
    fileSize: 2048,
    mimeType: 'application/pdf',
    originalFilename: 'signed.pdf',
    uploadedAtUtc: '2026-08-10T09:30:00.000Z',
    ...overrides,
  }
}

function makeFile(name: string, type = 'application/pdf', size = 1024) {
  return new File([new Uint8Array(size)], name, { type })
}

function createDataTransfer(files: File[]) {
  return {
    types: ['Files'],
    items: files.map((file) => ({
      kind: 'file',
      type: file.type,
      getAsFile: () => file,
    })),
  }
}

function dropFiles(area: HTMLElement, files: File[]) {
  fireEvent.drop(area, { dataTransfer: createDataTransfer(files) })
}

function renderPanel(overrides: Partial<AttachmentPanelProps> = {}) {
  const onUpload = vi.fn()
  const onRemove = vi.fn()
  const onCancelPending = vi.fn()
  const utils = render(
    <AttachmentPanel
      attachments={[]}
      pendingUploads={[]}
      isUploading={false}
      onUpload={onUpload}
      onRemove={onRemove}
      onCancelPending={onCancelPending}
      {...overrides}
    />,
  )
  return { ...utils, onUpload, onRemove, onCancelPending }
}

function sectionSigned(container: HTMLElement) {
  return within(container.querySelector('[data-testid="attachment-section-signed"]')!)
}

function sectionSupporting(container: HTMLElement) {
  return within(container.querySelector('[data-testid="attachment-section-supporting"]')!)
}

describe('AttachmentPanel — copy and existing attachments', () => {
  it('renders Arabic section titles and the signed-original helper line', () => {
    const { container } = renderPanel()

    expect(screen.getByRole('heading', { name: 'النسخة الأصلية الموقعة' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'ملفات داعمة' })).toBeInTheDocument()
    expect(sectionSigned(container).getByText(/نسخة واحدة فقط/)).toBeInTheDocument()
    expect(sectionSupporting(container).getByText(/ملفات إضافية/)).toBeInTheDocument()
  })

  it('renders existing attachments with name, size and upload date in Arabic', () => {
    const signed = makeAttachment()
    const supporting = makeAttachment({
      id: 'att-2',
      attachmentType: 'Supporting',
      originalFilename: 'فاتورة.pdf',
      fileSize: 4096,
    })
    const { container } = renderPanel({ attachments: [signed, supporting] })

    const signedSection = sectionSigned(container)
    const signedRow = signedSection.getByTestId('attachment-row')
    expect(within(signedRow).getByText('signed.pdf')).toBeInTheDocument()
    expect(within(signedRow).getByTestId('attachment-meta').textContent).toContain(
      formatFileSize(2048),
    )
    expect(within(signedRow).getByTestId('attachment-meta').textContent).toContain(
      formatDate(signed.uploadedAtUtc),
    )
    // The wire attachment record carries no uploader, so the row states none
    // rather than inventing one.
    expect(within(signedRow).getByTestId('attachment-meta').textContent).not.toContain('بواسطة')

    const supportingSection = sectionSupporting(container)
    expect(supportingSection.getByText('فاتورة.pdf')).toBeInTheDocument()
    expect(supportingSection.getByTestId('attachment-meta').textContent).toContain(
      formatFileSize(4096),
    )
  })
})

describe('AttachmentPanel — single signed-original slot', () => {
  it('uploads only one signed file on selection and replaces a previous pending one', async () => {
    const previous = makeFile('previous.jpg', 'image/jpeg')
    const next = makeFile('next.jpg', 'image/jpeg')
    const pending: PendingAttachmentUpload = { file: previous, attachmentType: 'SignedOriginal' }
    const { onUpload, onCancelPending, container } = renderPanel({
      attachments: [makeAttachment()],
      pendingUploads: [pending],
    })

    dropFiles(sectionSigned(container).getByRole('button', { name: /اسحب وأفلت/ }), [
      next,
      previous,
    ])

    await waitFor(() => expect(onCancelPending).toHaveBeenCalledWith(previous))
    expect(onUpload).toHaveBeenCalledTimes(1)
    expect(onUpload.mock.calls[0]?.[0]).toHaveLength(1)
    expect(onUpload.mock.calls[0]?.[0][0]).toBe(next)
    expect(onUpload.mock.calls[0]?.[1]).toBe('SignedOriginal')
  })

  it('passes supporting selection with the Supporting type', async () => {
    const file = makeFile('note.pdf')
    const { onUpload, onCancelPending, container } = renderPanel()

    dropFiles(sectionSupporting(container).getByRole('button', { name: /اسحب وأفلت/ }), [file])

    await waitFor(() => expect(onUpload).toHaveBeenCalledWith([file], 'Supporting'))
    expect(onCancelPending).not.toHaveBeenCalled()
  })
})

describe('AttachmentPanel — pending upload rows', () => {
  it('shows a spinner while uploading and cancels instantly without a confirm', async () => {
    const file = makeFile('scan.jpg', 'image/jpeg')
    const pending: PendingAttachmentUpload = { file, attachmentType: 'Supporting', uploading: true }
    const user = userEvent.setup()
    const { onCancelPending } = renderPanel({ pendingUploads: [pending], isUploading: true })

    const row = screen.getByTestId('pending-upload-row')
    expect(within(row).getByText('scan.jpg')).toBeInTheDocument()
    expect(within(row).getByText(formatFileSize(file.size))).toBeInTheDocument()
    expect(screen.getByText('جارٍ الرفع...')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'إلغاء رفع scan.jpg' }))
    expect(onCancelPending).toHaveBeenCalledWith(file)
  })

  it('shows the failed state with the Arabic error and retries the upload', async () => {
    const file = makeFile('broken.pdf')
    const pending: PendingAttachmentUpload = {
      file,
      attachmentType: 'SignedOriginal',
      failed: true,
    }
    const user = userEvent.setup()
    const { onUpload } = renderPanel({ pendingUploads: [pending], uploadError: 'تعذر الرفع — 413' })

    const row = screen.getByTestId('pending-upload-row')
    expect(row).toHaveAttribute('data-failed', 'true')
    expect(within(row).getByRole('alert')).toHaveTextContent('تعذر الرفع — 413')

    await user.click(screen.getByTestId('pending-upload-retry'))
    expect(onUpload).toHaveBeenCalledWith([file], 'SignedOriginal')
  })

  it('marks only the file on the wire as uploading and leaves the queued ones waiting', () => {
    const active = makeFile('active.pdf')
    const queued = makeFile('queued.pdf')
    renderPanel({
      pendingUploads: [
        { file: active, attachmentType: 'Supporting', uploading: true },
        { file: queued, attachmentType: 'Supporting' },
      ],
      isUploading: true,
    })

    const rows = screen.getAllByTestId('pending-upload-row')
    expect(within(rows[0]!).getByText('جارٍ الرفع...')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('في الانتظار...')).toBeInTheDocument()
    expect(within(rows[1]!).queryByText('جارٍ الرفع...')).not.toBeInTheDocument()
  })

  it('prefers the per-file Arabic error over the shared one', () => {
    const file = makeFile('broken.pdf')
    renderPanel({
      pendingUploads: [
        { file, attachmentType: 'Supporting', failed: true, error: 'خطأ خاص بالملف' },
      ],
      uploadError: 'خطأ عام',
    })

    expect(screen.getByTestId('pending-upload-error')).toHaveTextContent('خطأ خاص بالملف')
  })
})

describe('AttachmentPanel — remove flow', () => {
  it('requires a destructive confirm before removing an existing attachment', async () => {
    const attachment = makeAttachment({ originalFilename: 'فاتورة.pdf' })
    const user = userEvent.setup()
    const { onRemove } = renderPanel({ attachments: [attachment] })

    await user.click(screen.getByRole('button', { name: 'حذف المرفق فاتورة.pdf' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'حذف المرفق' })
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByText(/سيتم حذف المرفق «فاتورة.pdf» نهائياً/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'إلغاء' }))
    await waitFor(() => expect(onRemove).not.toHaveBeenCalled())

    await user.click(screen.getByRole('button', { name: 'حذف المرفق فاتورة.pdf' }))
    const dialogAgain = await screen.findByRole('alertdialog', { name: 'حذف المرفق' })
    await user.click(within(dialogAgain).getByRole('button', { name: 'حذف' }))

    await waitFor(() => expect(onRemove).toHaveBeenCalledWith(attachment))
  })
})

describe('AttachmentPanel — failed delete feedback (e24-t10 / B1)', () => {
  it('renders the parent delete error as an alert and keeps the attachment listed', () => {
    const attachment = makeAttachment()
    renderPanel({ attachments: [attachment], deleteError: 'تعذر حذف المرفق — 409' })

    const alert = screen.getByTestId('attachment-delete-error')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent('تعذر حذف المرفق — 409')
    // The failed delete changes nothing about the stored row, and the panel
    // says nothing that would suggest otherwise.
    expect(screen.getByTestId('attachment-name')).toHaveTextContent('signed.pdf')
    expect(screen.getByRole('button', { name: 'حذف المرفق signed.pdf' })).toBeInTheDocument()
  })

  it('renders no delete alert while the parent reports no failure', () => {
    const { container } = renderPanel({ attachments: [makeAttachment()], deleteError: null })

    expect(container.querySelector('[data-testid="attachment-delete-error"]')).toBeNull()
  })
})

describe('AttachmentPanel — readOnly', () => {
  it('hides remove, cancel and picker actions but keeps the list readable', () => {
    const attachment = makeAttachment()
    const file = makeFile('scan.jpg', 'image/jpeg')
    const pending: PendingAttachmentUpload = { file, attachmentType: 'Supporting' }
    renderPanel({ attachments: [attachment], pendingUploads: [pending], readOnly: true })

    expect(screen.getByText('signed.pdf')).toBeInTheDocument()
    expect(screen.getByText('scan.jpg')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'حذف المرفق signed.pdf' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'إلغاء رفع scan.jpg' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /اسحب وأفلت/ })).not.toBeInTheDocument()
  })
})

describe('AttachmentPanel — signed-original gate status row', () => {
  it('shows the warning hint when no signed original exists', () => {
    renderPanel()

    const gate = screen.getByTestId('attachment-gate-missing')
    expect(gate).toHaveTextContent('النسخة الأصلية الموقعة مطلوبة للترحيل')
    expect(screen.queryByTestId('attachment-gate-satisfied')).not.toBeInTheDocument()
  })

  it('shows the satisfied badge when policy reports signedOriginalSatisfied', () => {
    renderPanel({
      policy: { signedOriginalSatisfied: true, blockers: [] },
    })

    const gate = screen.getByTestId('attachment-gate-satisfied')
    expect(gate).toHaveTextContent('النسخة الأصلية الموقعة مرفوعة')
    expect(screen.queryByTestId('attachment-gate-missing')).not.toBeInTheDocument()
  })

  it('mirrors the server gate even when an attachment list row exists', () => {
    renderPanel({
      attachments: [makeAttachment()],
      policy: { signedOriginalSatisfied: false, blockers: [] },
    })

    expect(screen.getByTestId('attachment-gate-missing')).toHaveTextContent(
      'النسخة الأصلية الموقعة مطلوبة للترحيل',
    )
    expect(screen.queryByTestId('attachment-gate-satisfied')).not.toBeInTheDocument()
  })

  it('states the requirement and the canonical reason for a bare signed-original blocker code', () => {
    // The gate row OWNS the signed-original reason (eiams-frontend-n31q): it
    // sits next to the badge that states the requirement, so it is where a user
    // looks for the reason. The sentence comes from the shared policy-gate copy
    // — never from the server's English `message`.
    renderPanel({
      policy: {
        signedOriginalSatisfied: false,
        blockers: [{ code: 'signed_original_missing' }],
      },
    })

    const gate = screen.getByTestId('attachment-gate-missing')
    expect(gate).toHaveTextContent('النسخة الأصلية الموقعة مطلوبة للترحيل')
    expect(gate).toHaveTextContent('النسخة الموقعة من المستند مطلوبة قبل الترحيل.')
    expect(screen.queryByText('The signed copy is required.')).toBeNull()
  })

  /**
   * The signed-original statement has one owner per screen: this row, which
   * sits next to the badge that states the requirement. The action bars omit
   * the same blocker as a duplicate, so the identical Arabic sentence is never
   * printed twice on one document screen.
   */
  it("states the server's own Arabic reason when the blocker carries one", () => {
    const reasonAr = 'لا توجد نسخة ورقية موقّعة صالحة.'
    renderPanel({
      policy: {
        signedOriginalSatisfied: false,
        blockers: [{ code: 'document.signed_original_missing', message: reasonAr }],
      },
    })

    const gate = screen.getByTestId('attachment-gate-missing')
    expect(gate).toHaveTextContent('النسخة الأصلية الموقعة مطلوبة للترحيل')
    expect(gate).toHaveTextContent(reasonAr)
  })

  it('states the reason for the backend’s own dotted signed-copy code', () => {
    // The canonical vocabulary accepts the backend's spelling too, so the row
    // answers for it instead of leaving the reason to a second surface.
    renderPanel({
      policy: {
        signedOriginalSatisfied: false,
        blockers: [{ code: 'WarehouseDocuments.SignedCopyRequired' }],
      },
    })

    expect(screen.getByTestId('attachment-gate-missing')).toHaveTextContent(
      'يجب إرفاق النسخة الموقعة قبل الترحيل.',
    )
  })

  it('states no reason when the policy carries no signed-original blocker', () => {
    renderPanel({
      policy: {
        signedOriginalSatisfied: false,
        blockers: [{ code: 'WAREHOUSE_DOCUMENTS_LINES_REQUIRED' }],
      },
    })

    const gate = screen.getByTestId('attachment-gate-missing')
    expect(gate).toHaveTextContent('النسخة الأصلية الموقعة مطلوبة للترحيل')
    expect(gate.querySelector('[data-slot="attachment-gate-reason"]')).toBeNull()
  })

  it('falls back to attachment presence when no policy is provided', () => {
    renderPanel({ attachments: [makeAttachment()] })

    expect(screen.getByTestId('attachment-gate-satisfied')).toHaveTextContent(
      'النسخة الأصلية الموقعة مرفوعة',
    )
  })

  it('reports the gate as moot on a Posted document even when the policy is unsatisfied', () => {
    renderPanel({
      documentStatus: 'Posted',
      policy: { signedOriginalSatisfied: false, blockers: [] },
    })

    expect(screen.getByTestId('attachment-gate-moot')).toHaveTextContent(
      'النسخة الموقعة غير مطلوبة بعد الآن',
    )
    expect(screen.queryByTestId('attachment-gate-missing')).not.toBeInTheDocument()
    expect(screen.queryByTestId('attachment-gate-satisfied')).not.toBeInTheDocument()
  })

  it('reports the gate as moot on Reversed and Cancelled documents', () => {
    const first = renderPanel({ documentStatus: 'Reversed' })
    expect(first.getByTestId('attachment-gate-moot')).toBeInTheDocument()
    first.unmount()

    const second = renderPanel({ documentStatus: 'Cancelled' })
    expect(second.getByTestId('attachment-gate-moot')).toBeInTheDocument()
    second.unmount()
  })

  it('still warns on Draft and Submitted documents', () => {
    const first = renderPanel({ documentStatus: 'Draft' })
    expect(first.getByTestId('attachment-gate-missing')).toBeInTheDocument()
    first.unmount()

    const second = renderPanel({ documentStatus: 'Submitted' })
    expect(second.getByTestId('attachment-gate-missing')).toBeInTheDocument()
    second.unmount()
  })
})

/**
 * F-14: the panel renders the SERVER's attachment limits instead of a
 * hard-coded 5 MB, and the signed-original gate can describe the attachment the
 * server accepted without ever carrying its bytes.
 */
describe('AttachmentPanel — server-owned attachment limits (F-14)', () => {
  const SERVER_MAX_SIZE_BYTES = 20 * 1024 * 1024
  const SERVER_CONTENT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const

  function policyWithLimits(overrides: Partial<AttachmentPanelPolicy> = {}): AttachmentPanelPolicy {
    return {
      signedOriginalSatisfied: false,
      blockers: [],
      maxSizeBytes: SERVER_MAX_SIZE_BYTES,
      allowedContentTypes: SERVER_CONTENT_TYPES,
      ...overrides,
    }
  }

  function sectionElement(container: HTMLElement, kind: 'signed' | 'supporting'): HTMLElement {
    const element = container.querySelector(
      kind === 'signed'
        ? '[data-testid="attachment-section-signed"]'
        : '[data-testid="attachment-section-supporting"]',
    )
    if (element === null) {
      throw new Error(`attachment section (${kind}) not found`)
    }
    return element as HTMLElement
  }

  it("renders the server's max size and allowed content types, not a hard-coded 5 MB", () => {
    const { container } = renderPanel({ policy: policyWithLimits() })
    const signed = sectionElement(container, 'signed')
    const supporting = sectionElement(container, 'supporting')

    // The Arabic type list comes from the server's `allowedContentTypes`.
    expect(within(signed).getByText(/JPG \/ PNG \/ PDF/)).toBeInTheDocument()
    expect(within(supporting).getByText(/JPG \/ PNG \/ PDF/)).toBeInTheDocument()
    // The Arabic size label comes from the server's `maxSizeBytes` (20 MB).
    expect(signed.textContent).toContain(formatFileSize(SERVER_MAX_SIZE_BYTES))
    expect(supporting.textContent).toContain(formatFileSize(SERVER_MAX_SIZE_BYTES))
    // The old hard-coded 5 MB must be gone from the section copy.
    expect(signed.textContent).not.toContain(formatFileSize(5 * 1024 * 1024))
    expect(supporting.textContent).not.toContain(formatFileSize(5 * 1024 * 1024))
  })

  it('falls back to number-free Arabic copy when the policy carries no limits', () => {
    const { container } = renderPanel({
      policy: { signedOriginalSatisfied: false, blockers: [] },
    })

    // Scope to the description paragraph: the dropzone keeps its own client
    // hint below it, and that hint legitimately shows the client default size.
    const signedDescription = within(sectionElement(container, 'signed')).getByText(
      /وفق سياسة الخادم/,
    )
    const supportingDescription = within(sectionElement(container, 'supporting')).getByText(
      /وفق سياسة الخادم/,
    )

    expect(signedDescription).toHaveTextContent('نسخة واحدة فقط — وفق سياسة الخادم')
    expect(supportingDescription).toHaveTextContent('ملفات إضافية — وفق سياسة الخادم')
    // Never a hard-coded number the server did not send (F-14).
    expect(signedDescription.textContent).not.toMatch(/[0-9٠-٩]/)
    expect(supportingDescription.textContent).not.toMatch(/[0-9٠-٩]/)
  })

  it('renders the satisfying signed-original metadata without any file bytes', () => {
    const metadata = {
      attachmentId: 'att-satisfier-1',
      filename: 'signed-original.pdf',
      mimeType: 'application/pdf',
      size: 123456,
      uploadedAtUtc: '2026-08-10T09:30:00.000Z',
      uploadedBy: 'user-42',
      checksum: 'sha256:abc123def456',
    }
    renderPanel({
      policy: policyWithLimits({
        signedOriginalSatisfied: true,
        satisfyingSignedOriginal: metadata,
      }),
    })

    const summary = screen.getByTestId('signed-original-satisfier')
    expect(within(summary).getByText('معرّف المرفق')).toBeInTheDocument()
    expect(within(summary).getByText('att-satisfier-1')).toBeInTheDocument()
    expect(within(summary).getByText('signed-original.pdf')).toBeInTheDocument()
    expect(within(summary).getByText('application/pdf')).toBeInTheDocument()
    expect(within(summary).getByText(formatFileSize(metadata.size))).toBeInTheDocument()
    expect(within(summary).getByText(formatDateTime(metadata.uploadedAtUtc))).toBeInTheDocument()
    expect(within(summary).getByText('sha256:abc123def456')).toBeInTheDocument()

    // Never the bytes: the summary is identity + size + checksum, never a
    // data URL, base64 blob or download handle.
    expect(summary.innerHTML).not.toContain('data:')
    expect(summary.textContent).not.toContain('base64')
    expect(summary.querySelector('a')).toBeNull()
    expect(summary.querySelector('img')).toBeNull()
  })

  /**
   * The wire carries the uploader's USER ID only — no display name, and the
   * frontend has no user directory to resolve one — so the row must not print
   * that id as if it were a name.
   */
  it('names the uploader in Arabic and keeps the raw id as secondary text', () => {
    const metadata = {
      attachmentId: 'att-satisfier-1',
      filename: 'signed-original.pdf',
      mimeType: 'application/pdf',
      size: 123456,
      uploadedAtUtc: '2026-08-10T09:30:00.000Z',
      uploadedBy: 'fa74c546-6796-40b9-8110-a81c17d9f934',
      checksum: 'sha256:abc123def456',
    }
    renderPanel({
      policy: policyWithLimits({
        signedOriginalSatisfied: true,
        satisfyingSignedOriginal: metadata,
      }),
    })

    const summary = screen.getByTestId('signed-original-satisfier')
    expect(within(summary).getByText('رفعه')).toBeInTheDocument()
    expect(within(summary).getByText('مستخدم معروف')).toBeInTheDocument()
    // The id is never the visible label, only the secondary text behind it.
    expect(within(summary).queryByText(metadata.uploadedBy)).toBeNull()
    expect(summary.textContent).not.toContain(metadata.uploadedBy)
    const uploaderValue = within(summary).getByText('مستخدم معروف')
    expect(uploaderValue).toHaveAttribute('title', metadata.uploadedBy)
  })

  it('renders no satisfier summary when the policy carries none', () => {
    renderPanel({ policy: policyWithLimits({ signedOriginalSatisfied: false }) })

    expect(screen.queryByTestId('signed-original-satisfier')).not.toBeInTheDocument()
  })
})
