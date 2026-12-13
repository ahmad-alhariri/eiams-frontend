import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const reportApiError = vi.hoisted(() => vi.fn())

vi.mock('@/shared/services/api-error', () => ({ reportApiError }))

import { useSubmitFeedback } from './use-submit-feedback'

describe('useSubmitFeedback', () => {
  beforeEach(() => {
    reportApiError.mockClear()
  })

  it('reports a failure with NO options and re-throws, exactly as before', async () => {
    const error = new Error('boom')
    const { result } = renderHook(() => useSubmitFeedback())

    await expect(
      result.current(async () => {
        throw error
      }),
    ).rejects.toBe(error)

    // The legacy call signature is preserved: no second argument is supplied.
    expect(reportApiError).toHaveBeenCalledTimes(1)
    expect(reportApiError).toHaveBeenCalledWith(error)
    expect(reportApiError.mock.calls[0]).toHaveLength(1)
  })

  it('forwards ReportApiErrorOptions to reportApiError and still re-throws', async () => {
    const error = new Error('conflict')
    const options = { conflictGuidanceAr: 'توجيه مخصص للمستخدم.' }
    const { result } = renderHook(() => useSubmitFeedback())

    await expect(
      result.current(async () => {
        throw error
      }, options),
    ).rejects.toBe(error)

    expect(reportApiError).toHaveBeenCalledTimes(1)
    // Same object identity: the option is forwarded, not rebuilt.
    expect(reportApiError.mock.calls[0]?.[1]).toBe(options)
    expect(reportApiError).toHaveBeenCalledWith(error, options)
  })

  it('does not report anything when the action succeeds', async () => {
    const { result } = renderHook(() => useSubmitFeedback())

    await result.current(async () => {})

    expect(reportApiError).not.toHaveBeenCalled()
  })
})
