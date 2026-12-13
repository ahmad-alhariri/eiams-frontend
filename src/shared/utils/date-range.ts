/**
 * Local day-boundary conversion and date-range validation shared by the
 * filtered list pages (audit explorer, stock movements ledger).
 *
 * The backend treats a range as half-open `[fromUtc, toUtc)` and refuses
 * (400) a range that is half filled, inverted or longer than the server's
 * `DateRangeLimits.MaximumRange` (366 days). A date picker yields a local
 * calendar day, so the lower bound is the start of that local day and the
 * upper bound is the END of that local day (`23:59:59.999` local) — sending
 * the upper bound as the picked day's midnight would silently exclude the
 * whole chosen day.
 *
 * Validation therefore runs on the EFFECTIVE bounds that will be sent:
 * picking the same calendar day for both bounds is a valid one-day range
 * (local midnight → local end-of-day), while a `from` day after the `to`
 * day is inverted.
 */

/** The server's `DateRangeLimits.MaximumRange` (`TimeSpan.FromDays(366)`). */
export const MAX_DATE_RANGE_DAYS = 366

const DAY_MS = 24 * 60 * 60 * 1000

/** Which of the two filters a message belongs to. */
export type DateRangeField = 'from' | 'to'

export interface LocalDateRange {
  readonly from: Date | undefined
  readonly to: Date | undefined
}

export interface DateRangeLabels {
  readonly fromLabelAr: string
  readonly toLabelAr: string
}

export interface DateRangeError {
  /** The filter the message is shown under. */
  readonly field: DateRangeField
  /** The Arabic message shown under that filter. */
  readonly messageAr: string
}

/** Local midnight at the start of `date`'s calendar day. */
export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

/** `23:59:59.999` local — the last instant of `date`'s calendar day. */
export function endOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999)
}

export function startOfLocalDayIso(date: Date | undefined): string | undefined {
  return date === undefined ? undefined : startOfLocalDay(date).toISOString()
}

export function endOfLocalDayIso(date: Date | undefined): string | undefined {
  return date === undefined ? undefined : endOfLocalDay(date).toISOString()
}

/**
 * Reports why a range would be refused by the server, or `null` when it is
 * acceptable (both bounds absent, or both present and within the rule).
 *
 * The message always lands on the field the user still has to fix: the bound
 * that is missing, or the upper bound for a range that is inverted or too
 * long — that one has to move for the range to become valid.
 */
export function localDateRangeError(
  range: LocalDateRange,
  labels: DateRangeLabels,
  maxRangeDays: number = MAX_DATE_RANGE_DAYS,
): DateRangeError | null {
  const { from, to } = range
  if (from === undefined && to === undefined) {
    return null
  }
  if (from === undefined) {
    return {
      field: 'from',
      messageAr: `حدّد «${labels.fromLabelAr}» و«${labels.toLabelAr}» معًا.`,
    }
  }
  if (to === undefined) {
    return {
      field: 'to',
      messageAr: `حدّد «${labels.fromLabelAr}» و«${labels.toLabelAr}» معًا.`,
    }
  }
  const fromMs = startOfLocalDay(from).getTime()
  const toMs = endOfLocalDay(to).getTime()
  if (fromMs >= toMs) {
    return {
      field: 'to',
      messageAr: `يجب أن يكون «${labels.toLabelAr}» بعد «${labels.fromLabelAr}».`,
    }
  }
  if (toMs - fromMs > maxRangeDays * DAY_MS) {
    return {
      field: 'to',
      messageAr: `نطاق «${labels.fromLabelAr}» و«${labels.toLabelAr}» لا يتجاوز ${maxRangeDays} يومًا.`,
    }
  }
  return null
}
