import { NavLink } from "react-router"

import { cn } from "./cn"

export interface TabItem {
  label: string
  to: string
  /** The tab is the open one at its own address only, and not at the addresses under it. */
  end?: boolean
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
            "border-b-2 px-3 py-2 text-fs-body whitespace-nowrap",
            isActive ? "border-brand font-bold text-brand" : "border-transparent font-medium text-ink-mid hover:text-ink",
          )}
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  )
}
