import type { ReactNode } from "react"

import { cn } from "./cn"

/** A small label in a line of text or a cell of a table, such as "まだログインしていません". */
export function Tag({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 items-center rounded-tag border border-border-soft bg-surface-subtle px-1.5 text-fs-micro leading-none font-semibold whitespace-nowrap text-ink-mid">
      <span className="text-trim-cap">{children}</span>
    </span>
  )
}

/** The color family of a status. A status is never told by its color alone: it has a mark and a name too. */
export type StatusTone = "critical" | "warning" | "success" | "running" | "idle"

/** The shape before the name of a status. */
export type StatusMark = "cross" | "alert" | "check" | "dots" | "dash"

const MARKS: Record<StatusMark, ReactNode> = {
  cross: <path d="m3 3 6 6m0-6-6 6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />,
  alert: (
    <>
      <path d="M6 1.75v5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="6" cy="10" r="1.1" fill="currentColor" />
    </>
  ),
  check: <path d="M2.25 6.5 4.75 9l5-6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />,
  dots: (
    <>
      <circle cx="2" cy="6" r="1.1" fill="currentColor" />
      <circle cx="6" cy="6" r="1.1" fill="currentColor" />
      <circle cx="10" cy="6" r="1.1" fill="currentColor" />
    </>
  ),
  dash: <path d="M3 6h6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />,
}

const TONE: Record<StatusTone, string> = {
  critical: "border-critical-border bg-critical-bg text-critical-fg",
  warning: "border-warn-border bg-warn-bg text-warn-fg",
  success: "border-ok-border bg-ok-bg text-ok-fg",
  running: "border-brand-tint bg-brand-soft text-brand-deep",
  idle: "border-border-soft bg-surface-subtle text-ink-soft",
}

interface StatusTagProps {
  tone: StatusTone
  mark: StatusMark
  children: ReactNode
}

/** A status as a colored chip: its mark and its name. */
export function StatusTag({ tone, mark, children }: StatusTagProps) {
  return (
    <span className={cn("inline-flex h-5 items-center gap-1 rounded-tag border px-1.75 text-fs-label leading-none font-semibold whitespace-nowrap", TONE[tone])}>
      <svg viewBox="0 0 12 12" aria-hidden="true" className="inline-block size-[0.9em] shrink-0">{MARKS[mark]}</svg>
      <span className="text-trim-cap">{children}</span>
    </span>
  )
}
