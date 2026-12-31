/**
 * How the screens write a time and a number. The Zuke server is for one
 * organisation in Japan, so the times are Japan time whatever the browser is
 * set to, and the server and the browser render the same text.
 */

const INSTANT = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

const NUMBER = new Intl.NumberFormat("ja-JP")

/** `2026/12/24 12:15`, in Japan time. */
export function formatInstant(iso: string): string {
  return INSTANT.format(new Date(iso))
}

/** A whole number with separators: `2,870,000,000,000`. */
export function formatNumber(value: number): string {
  return NUMBER.format(value)
}

const DAY = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" })

/** `2026/12/24`: the day of a time in Japan time, or a day that is written `2026-12-24` as it is. */
export function formatDay(value: string): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return day === null ? DAY.format(new Date(value)) : `${day[1]}/${day[2]}/${day[3]}`
}

/**
 * The days that something lasts: `12/02 〜 12/31`, or `12/31` for one day.
 * The year is written when one of the days is not in the year of `now`.
 */
export function formatDays(from: string, to: string, now: string): string {
  const [first, last, today] = [formatDay(from), formatDay(to), formatDay(now)]
  const year = today.slice(0, 5)
  const short = first.startsWith(year) && last.startsWith(year)
  const written = (day: string) => short ? day.slice(5) : day
  return first === last ? written(first) : `${written(first)} 〜 ${written(last)}`
}

/**
 * An amount of yen with about three digits that say something: `23,876`,
 * `829`, `16.2`, `0.76`, `0`. A unit price for one TiB is a whole number of
 * yen, and one for a thousand requests is a part of a yen. The zeros at the
 * end of a fraction are left out: a price that was typed as `50` is `50`.
 */
export function formatYen(value: number): string {
  const digits = value >= 99.95 ? 0 : value >= 9.995 ? 1 : 2
  return value.toLocaleString("ja-JP", { minimumFractionDigits: 0, maximumFractionDigits: digits })
}

/** An amount of US dollars as the price list writes it, without the zeros at its end: `0.025`, `0.0138`, `0.114`, `0`. */
export function formatUsd(value: number): string {
  return value.toFixed(7).replace(/\.?0+$/, "")
}

const SIZE_UNITS = ["KiB", "MiB", "GiB", "TiB", "PiB"] as const

/**
 * A size in bytes with three significant digits and a unit of 1,024:
 * `512 B`, `1.50 KiB`, `84.0 GiB`, `9.31 TiB`. A value of 1,000 or more goes
 * to the next unit, so that the number never has more than three digits before
 * the point.
 */
export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  let value = bytes / 1024
  let unit = 0
  while (value >= 999.5 && unit < SIZE_UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = value >= 99.95 ? 0 : value >= 9.995 ? 1 : 2
  return `${value.toFixed(digits)} ${SIZE_UNITS[unit] ?? ""}`
}

/**
 * A size that can be less than nothing, as what a service grew by in a day:
 * `+2.31 GiB`, `0 B`, `−1.52 GiB`. The sign is a minus sign and not a hyphen.
 */
export function formatSignedSize(bytes: number): string {
  const whole = Math.round(bytes)
  return whole < 0 ? `−${formatSize(-whole)}` : whole > 0 ? `+${formatSize(whole)}` : formatSize(0)
}

const DURATION = /^(?:\d+[smhd])+$/
const DURATION_PART = /(\d+)([smhd])/g
const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const

/**
 * A duration of a configuration file (`30s`, `5m`, `1h`, `1d`, `1h30m`) in
 * seconds. Null for a text that is no duration, or for one too long to count.
 */
export function durationSeconds(text: string): number | null {
  if (!DURATION.test(text)) return null
  let seconds = 0
  for (const [, digits, unit] of text.matchAll(DURATION_PART)) {
    seconds += Number(digits) * UNIT_SECONDS[unit as keyof typeof UNIT_SECONDS]
  }
  return Number.isSafeInteger(seconds) ? seconds : null
}

const DURATION_UNITS = [
  { seconds: 86_400, name: "日" },
  { seconds: 3600, name: "時間" },
  { seconds: 60, name: "分" },
  { seconds: 1, name: "秒" },
] as const

/**
 * A length of time in its largest unit, and in the next one when that is not
 * zero: `36 分`, `1 時間 5 分`, `30 日`, `0 秒`. A part of a second is dropped.
 */
export function formatDuration(seconds: number): string {
  let rest = Math.max(0, Math.floor(seconds))
  const first = DURATION_UNITS.findIndex((unit) => rest >= unit.seconds)
  if (first === -1) return "0 秒"
  const parts: string[] = []
  for (const unit of DURATION_UNITS.slice(first, first + 2)) {
    const count = Math.floor(rest / unit.seconds)
    rest -= count * unit.seconds
    if (count > 0) parts.push(`${formatNumber(count)} ${unit.name}`)
  }
  return parts.join(" ")
}

const INTERVALS = new Map([[86_400, "毎日"], [7 * 86_400, "毎週"], [31 * 86_400, "毎月"]])

/** How often something is done that waits `seconds` between two times: `毎日`, `毎週`, `3 日ごと`. */
export function formatInterval(seconds: number): string {
  return INTERVALS.get(seconds) ?? `${formatDuration(seconds)}ごと`
}

const SNAPSHOT = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/

/**
 * The time that the name of a snapshot says (`20261224T031500Z`), in the form
 * that `formatInstant` reads. Null for a name of another form.
 */
export function snapshotInstant(name: string): string | null {
  const parts = SNAPSHOT.exec(name)
  if (parts === null) return null
  const [, year, month, day, hour, minute, second] = parts
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`
  return Number.isNaN(Date.parse(iso)) ? null : iso
}
