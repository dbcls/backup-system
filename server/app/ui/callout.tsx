import type { ReactNode } from "react"

import { cn } from "./cn"
import { Icon, type IconName } from "./icons"

export type CalloutTone = "info" | "ok" | "warn" | "critical"

const TONE: Record<CalloutTone, { box: string, icon: IconName }> = {
  info: { box: "border-border-soft bg-surface-subtle text-ink-mid", icon: "info" },
  ok: { box: "border-ok-border bg-ok-bg text-ok-fg", icon: "circle-check" },
  warn: { box: "border-warn-border bg-warn-bg text-warn-fg", icon: "triangle-alert" },
  critical: { box: "border-critical-border bg-critical-bg text-critical-fg", icon: "triangle-alert" },
}

interface CalloutProps {
  tone?: CalloutTone
  /** `status` for what an operation did, `alert` for why it was refused. Left out for a note that is always there. */
  role?: "status" | "alert"
  children: ReactNode
}

/** A notice in the flow of a screen: what an operation did, why it was refused, or a note about the part under it. */
export function Callout({ tone = "info", role, children }: CalloutProps) {
  return (
    <div role={role} className={cn("flex items-start gap-2 rounded-button border px-3.5 py-2.5 text-fs-body-sm leading-relaxed", TONE[tone].box)}>
      <Icon name={TONE[tone].icon} className="mt-[0.3em]" />
      <div className="min-w-0">{children}</div>
    </div>
  )
}
