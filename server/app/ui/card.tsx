import type { ReactNode } from "react"

import { cn } from "./cn"

interface CardProps {
  children: ReactNode
  /**
   * `lg` is a card that holds a whole part of a screen. `none` is a card whose
   * content reaches its edges, such as a table under a `CardHeader`.
   */
  padding?: "none" | "lg"
}

/** A white block on the page: every part of a screen is in one. */
export function Card({ children, padding = "lg" }: CardProps) {
  return (
    <div className={cn("rounded-card border border-border-soft bg-surface shadow-card", padding === "lg" ? "p-6" : "overflow-hidden")}>
      {children}
    </div>
  )
}

/** The heading and the controls over the content of a `padding="none"` card, with a line under them. */
export function CardHeader({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border-soft px-6 py-4">
      {children}
    </div>
  )
}

/** A note under the content of a `padding="none"` card, with a line over it. */
export function CardFooter({ children }: { children: ReactNode }) {
  return (
    <div className="border-t border-border-soft px-6 py-2.5 text-fs-label text-ink-soft">
      {children}
    </div>
  )
}
