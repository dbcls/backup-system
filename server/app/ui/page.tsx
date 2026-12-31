import type { ReactNode } from "react"

import { cn } from "./cn"

interface PageProps {
  children: ReactNode
  /** `narrow` is a screen that is read or filled in from top to bottom, such as a form. `full` is a list with many columns: it is as wide as the header. */
  width?: "full" | "wide" | "narrow"
}

const WIDTH = {
  full: "px-header-gutter",
  wide: "mx-auto max-w-content-max px-page-gutter",
  narrow: "mx-auto max-w-content-narrow px-page-gutter",
}

/** The frame of a screen, with its parts stacked. */
export function Page({ children, width = "wide" }: PageProps) {
  return (
    <main id="main" className={cn("flex w-full flex-1 flex-col gap-4 py-4", WIDTH[width])}>
      {children}
    </main>
  )
}
