import { useCallback } from 'react'

import { reportApiError, type ReportApiErrorOptions } from '@/shared/services/api-error'

/**
 * Wraps an async form action so API failures are reported once, in Arabic,
 * and re-thrown for the caller's own error handling (e.g. inline field
 * mapping). Success toasts remain the caller's responsibility.
 *
 * Callers that know the entity they are editing may pass `options` so a conflict
 * renders entity-specific guidance instead of the shared fallback. Omitting it
 * keeps the original behaviour and call signature exactly as before.
 */
export function useSubmitFeedback() {
  return useCallback(
    async (action: () => Promise<void>, options?: ReportApiErrorOptions): Promise<void> => {
      try {
        await action()
      } catch (error: unknown) {
        if (options === undefined) {
          reportApiError(error)
        } else {
          reportApiError(error, options)
        }
        throw error
      }
    },
    [],
  )
}
