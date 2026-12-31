import type { ReactNode } from "react"

import { cn } from "./cn"
import { Icon } from "./icons"

interface TableProps {
  /** What the table lists, for a reader who does not see it. */
  caption: string
  children: ReactNode
}

/**
 * A table in a card, with its headings on the brand color. A table wider than
 * the card scrolls sideways in its own box.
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

/** The heading of a column. A column with no heading to show has the buttons of its rows. */
export function Th({ children, align = "left" }: CellProps) {
  return (
    <th
      scope="col"
      className={cn(
        "bg-brand px-3 py-1.75 font-semibold whitespace-nowrap text-white shadow-th last:shadow-none",
        align === "right" ? "text-right" : "text-left",
      )}
    >
      {children ?? <span className="sr-only">操作</span>}
    </th>
  )
}

interface TrProps {
  children: ReactNode
  /** The next row says more of this one: there is no rule between the two. */
  joined?: boolean
  /** Every cell has one line, and the cells sit in the middle of the row: for a row with a button, which is taller than a line. */
  middle?: boolean
}

/** A row of the body. The rule under it is on its cells. */
export function Tr({ children, joined = false, middle = false }: TrProps) {
  return <tr className={cn("group", joined && "joined", middle && "middle")}>{children}</tr>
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
        "border-b border-border-soft px-3 py-2 group-[.joined]:border-b-0",
        middle ? "align-middle" : "align-top group-[.middle]:align-middle",
        align === "right" && "text-right tabular-nums",
        (nowrap || align === "right") && "whitespace-nowrap",
      )}
    >
      {children}
    </td>
  )
}

const NOTE = { critical: "bg-critical-bg text-critical-fg", warn: "bg-warn-bg text-warn-fg", info: "bg-surface-subtle text-ink-mid" }

interface NoteRowProps {
  /** How many columns the table has. */
  span: number
  tone: "critical" | "warn" | "info"
  /** The next row is another note of the same row. */
  joined?: boolean
  children: ReactNode
}

/** What went wrong in the row above, or what there is to know of it, as wide as the table. The row above is a `joined` one. */
export function NoteRow({ span, tone, joined = false, children }: NoteRowProps) {
  return (
    <tr>
      <td colSpan={span} className={cn("px-3", joined ? "pb-1.5" : "border-b border-border-soft pb-2.5")}>
        <div className={cn("flex items-start gap-1.5 rounded-button px-2.5 py-1.5 text-fs-label leading-relaxed", NOTE[tone])}>
          <Icon name={tone === "info" ? "info" : "triangle-alert"} className="mt-[0.25em]" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
        </div>
      </td>
    </tr>
  )
}

/** The sentence in the place of a table or a list that has nothing to show. */
export function EmptyNotice({ children }: { children: ReactNode }) {
  return <p className="py-2 text-fs-body-sm text-ink-soft">{children}</p>
}
