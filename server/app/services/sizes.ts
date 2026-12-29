/**
 * How large the copies of a service are over time, and how fast they grow,
 * worked out from what its runs said (`docs/screens.md`).
 *
 * **A size is told by a run, and stays until the next run tells another.**
 * A policy that runs once a week says nothing on six days of seven, and its
 * copy is as large on those days as the last run left it.
 *
 * **The sizes are kept apart for each pair of a host and a policy**, and the
 * total of a day is the sum of what every pair had on that day. This is the
 * total that the list of services and the overview show for today.
 *
 * **A day is a day in Japan**, as every time on the screens is.
 *
 * The functions are pure.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const JST_MS = 9 * 60 * 60 * 1000

/** The day of a time in Japan, as the number of days since 1970-01-01 there. */
export function dayOf(time: Date): number {
  return Math.floor((time.getTime() + JST_MS) / DAY_MS)
}

/** The moment that a day in Japan starts. */
export function startOfDay(day: number): Date {
  return new Date(day * DAY_MS - JST_MS)
}

/** A day as a date: `2026-12-24`. */
export function dayText(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10)
}

/** The periods that the figure of the sizes can show, in days. */
export const SIZE_PERIODS = [30, 90, 365] as const

export type SizePeriod = typeof SIZE_PERIODS[number]

/**
 * The period that a screen opens with. The copies of what changed pile up
 * until the oldest is as old as the policy keeps, so 30 days do not reach the
 * day that a weekly policy stops growing.
 */
export const DEFAULT_SIZE_PERIOD: SizePeriod = 90

/** The period that an address asks for. Anything that is no period is the default. */
export function sizePeriodOf(asked: string | null): SizePeriod {
  return SIZE_PERIODS.find((days) => String(days) === asked) ?? DEFAULT_SIZE_PERIOD
}

/** What a run said that the copy of a policy of a host holds after it. */
export interface SizePoint {
  host: string
  policy: string
  /** When the run started. */
  at: Date
  /** The newest copy and the copies of what changed, together. */
  bytes: number
}

export interface PairSizes {
  host: string
  policy: string
  /** One value for each day. Null on the days before the first run that said a size. */
  bytes: (number | null)[]
}

export interface DailySizes {
  /** The first day, as `dayOf` counts. */
  firstDay: number
  /** By the host and the policy, in the order of their bytes. */
  pairs: PairSizes[]
  /** The sum of the pairs for each day. Null on the days before any run said a size. */
  total: (number | null)[]
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * The size of each pair, and of them all, at the end of each of the `days`
 * days up to `lastDay`.
 *
 * A point of a day before the first one is what the pair starts with. A point
 * of a day after the last one counts on the last day: the clock of a host can
 * be ahead, and the total of today has the run.
 */
export function dailySizes(points: SizePoint[], lastDay: number, days: number): DailySizes {
  const firstDay = lastDay - days + 1
  const byPair = new Map<string, { host: string, policy: string, points: SizePoint[] }>()
  for (const point of points) {
    const key = JSON.stringify([point.host, point.policy])
    const pair = byPair.get(key) ?? { host: point.host, policy: point.policy, points: [] }
    pair.points.push(point)
    byPair.set(key, pair)
  }

  const pairs = [...byPair.values()]
    .sort((a, b) => byName(a.host, b.host) || byName(a.policy, b.policy))
    .map((pair): PairSizes => {
      // A sort that keeps the order of two points of one moment: the later one in the list is the newer.
      const inOrder = [...pair.points].sort((a, b) => a.at.getTime() - b.at.getTime())
      const bytes: (number | null)[] = []
      let next = 0
      let held: number | null = null
      for (let day = firstDay; day <= lastDay; day++) {
        for (; next < inOrder.length; next++) {
          const point = inOrder[next]
          if (point === undefined || Math.min(dayOf(point.at), lastDay) > day) break
          held = point.bytes
        }
        bytes.push(held)
      }
      return { host: pair.host, policy: pair.policy, bytes }
    })

  const total = Array.from({ length: Math.max(0, days) }, (_, index) => {
    const held = pairs.flatMap((pair) => pair.bytes[index] ?? [])
    return held.length === 0 ? null : held.reduce((sum, bytes) => sum + bytes, 0)
  })
  return { firstDay, pairs, total }
}

/** The days that the growth looks back. No policy waits longer between two runs, so a run of every policy is in them. */
export const GROWTH_DAYS = 31

/** The days of results that a pair has to have before it counts: a few runs say little. */
export const GROWTH_LEAST_DAYS = 7

/** What the runs of one host and one policy say of its size, as far as the growth needs it. */
export interface PairGrowth {
  /** When the first run that said a size started. */
  firstAt: Date
  /** The size that the first run said. */
  firstBytes: number
  /** The size that the newest run of `GROWTH_DAYS` days ago or before said. Null for a pair whose first run is younger. */
  baseBytes: number | null
  /** The size that the newest run said. */
  bytes: number
}

/**
 * The bytes that a service grows by in a day: for each pair, what it grew by
 * in the last `GROWTH_DAYS` days, divided by the days, and the pairs added
 * up. Less than nothing for a service that shrank.
 *
 * **A pair that started later is measured from its first result.** What its
 * first run copied is not growth: a policy of 3 TiB that an owner adds would
 * otherwise be shown as 97 GiB a day for a month.
 *
 * Null when no pair has `GROWTH_LEAST_DAYS` days of results.
 */
export function dailyGrowth(pairs: PairGrowth[], now: Date): number | null {
  let sum: number | null = null
  for (const pair of pairs) {
    if (pair.baseBytes !== null) {
      sum = (sum ?? 0) + (pair.bytes - pair.baseBytes) / GROWTH_DAYS
      continue
    }
    const days = (now.getTime() - pair.firstAt.getTime()) / DAY_MS
    if (days < GROWTH_LEAST_DAYS) continue
    sum = (sum ?? 0) + (pair.bytes - pair.firstBytes) / days
  }
  return sum
}
