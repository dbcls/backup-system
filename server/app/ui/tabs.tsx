import { NavLink } from "react-router"

import { cn } from "./cn"

export interface TabItem {
  label: string
  to: string
  /** The tab is the open one at its own address only, and not at the addresses under it. */
  end?: boolean
  /** What the screen of the tab has that needs a look, as a sentence. The tab gets a mark, and the sentence is what the mark says. */
  mark?: string
}

interface TabsProps {
  /** What the tabs are of, for a reader who does not see them. */
  label: string
  items: TabItem[]
}

/** The screens of one thing, side by side. Each tab is a link to a screen with its own address. */
export function Tabs({ label, items }: TabsProps) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto">
      {items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end}
          className={({ isActive }) => cn(
            "inline-flex items-center border-b-2 px-3 py-2 text-fs-body whitespace-nowrap",
            isActive ? "border-brand font-bold text-brand" : "border-transparent font-medium text-ink-mid hover:text-ink",
          )}
        >
          {item.label}
          {item.mark !== undefined && (
            <>
              <span title={item.mark} className="ml-1.5 inline-flex size-4 items-center justify-center rounded-pill border border-warn-border bg-warn-bg text-warn-fg">
                <svg viewBox="0 0 12 12" aria-hidden="true" className="size-2.5">
                  <path d="M6 2v4.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                  <circle cx="6" cy="9.5" r="1.1" fill="currentColor" />
                </svg>
              </span>
              <span className="sr-only">{` (${item.mark})`}</span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  )
}
