import type { ReactNode } from "react"
import { Link } from "react-router"

import { cn } from "./cn"

interface PageProps {
  children: ReactNode
  /** `narrow` is a screen that is read or filled in from top to bottom, such as a form. */
  width?: "wide" | "narrow"
}

/** The frame of a screen: centered at the width of the content, with its parts stacked. */
export function Page({ children, width = "wide" }: PageProps) {
  return (
    <main id="main" className={cn("mx-auto flex w-full flex-1 flex-col gap-4 px-page-gutter py-4", width === "wide" ? "max-w-content-max" : "max-w-content-narrow")}>
      {children}
    </main>
  )
}

export interface Crumb {
  label: string
  /** Left out for the screen that is open. */
  to?: string
}

/** Where the open screen is under the list of services. */
export function Breadcrumb({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="現在の位置">
      <ol className="flex flex-wrap items-center gap-1.5 text-fs-body-sm">
        {items.map((item, index) => (
          <li key={`${index}-${item.label}`} className="inline-flex items-center gap-1.5">
            {index > 0 && <span aria-hidden="true" className="text-ink-soft">›</span>}
            {item.to === undefined
              ? <span aria-current="page" className="font-semibold text-ink">{item.label}</span>
              : <Link to={item.to} className="text-ink-mid hover:underline">{item.label}</Link>}
          </li>
        ))}
      </ol>
    </nav>
  )
}
