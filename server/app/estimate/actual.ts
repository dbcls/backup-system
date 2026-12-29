/**
 * How much of a policy changed in a day, measured from its runs
 * (`docs/estimate.md`): what the runs of the last 31 days put into
 * `history/`, for each day.
 *
 * **The measured value is shown beside the estimate and never used in it.**
 * It belongs to the policy as it ran, and an owner who gives the policy other
 * directories would get an estimate for a policy that no longer exists.
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** The days that the measured value looks back. */
export const ACTUAL_WINDOW_DAYS = 31

/** The days of results that there have to be before the value is shown: a few runs say little. */
export const ACTUAL_LEAST_DAYS = 7

export interface HistoryAdded {
  /** When the first run that says what it put into `history/` started. */
  firstAt: Date
  /** How many runs that say it started in the last `ACTUAL_WINDOW_DAYS` days. */
  runsInWindow: number
  /** What those runs put into `history/`, in bytes. */
  bytesInWindow: number
}

/**
 * The bytes that changed in a day. Null while the first result is younger
 * than `ACTUAL_LEAST_DAYS`, and null when no run of the window says anything:
 * a policy that stopped running did not change nothing.
 */
export function actualDailyChange(added: HistoryAdded, now: Date): number | null {
  const days = Math.min(ACTUAL_WINDOW_DAYS, (now.getTime() - added.firstAt.getTime()) / DAY_MS)
  return days >= ACTUAL_LEAST_DAYS && added.runsInWindow > 0 ? added.bytesInWindow / days : null
}

/** What changed in a day under one policy of one host, as its runs say. */
export interface ActualChange {
  host: string
  policy: string
  /** The bytes that changed in a day. */
  dailyBytes: number
}
