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

/** What a run shows for its status (`docs/screens.md`). */
export const RUN_STATUS_LABEL = {
  running: "実行中",
  success: "成功",
  partial: "一部失敗",
  failure: "失敗",
  skipped: "見送り",
} as const
