import type { ReactNode } from "react"

import { cn } from "./cn"

interface TableProps {
  /** What the table lists, for a reader who does not see it. */
  caption: string
  children: ReactNode
}

/**
 * A table in a card. A table wider than the card scrolls sideways in its own
 * box. The first and the last cell of a row have no padding on the outside,
 * so the text of the table is in line with the heading of the card.
 */
export function Table({ caption, children }: TableProps) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-fs-body-sm">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  )
}

interface CellProps {
  children?: ReactNode
  /** `right` is for a number, so that the digits of a column line up. */
  align?: "left" | "right"
}

/** The heading of a column. */
export function Th({ children, align = "left" }: CellProps) {
  return (
    <th
      scope="col"
      className={cn(
        "border-b border-border-soft px-3 py-2 text-fs-label font-semibold whitespace-nowrap text-ink-soft first:pl-0 last:pr-0",
        align === "right" ? "text-right" : "text-left",
      )}
    >
      {children}
    </th>
  )
}

/** A row of the body. The rule under it is on its cells: the last row has none. */
export function Tr({ children }: { children: ReactNode }) {
  return <tr className="group">{children}</tr>
}

interface TdProps extends CellProps {
  /** The cell keeps its text on one line. */
  nowrap?: boolean
  /** The cell sits in the middle of its row: for a row of one line that has boxes and buttons, which are not equally tall. */
  middle?: boolean
  /** How many columns the cell is as wide as: a row that shows more of the row above it has one cell. */
  span?: number
}

export function Td({ children, align = "left", nowrap = false, middle = false, span }: TdProps) {
  return (
    <td
      colSpan={span}
      className={cn(
        "border-b border-brand-soft px-3 py-2 first:pl-0 last:pr-0 group-last:border-b-0",
        middle ? "align-middle" : "align-top",
        align === "right" && "text-right tabular-nums",
        (nowrap || align === "right") && "whitespace-nowrap",
      )}
    >
      {children}
    </td>
  )
}

/** The sentence in the place of a table or a list that has nothing to show. */
export function EmptyNotice({ children }: { children: ReactNode }) {
  return <p className="py-4 text-fs-body-sm text-ink-soft">{children}</p>
}
