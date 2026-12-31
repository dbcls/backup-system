import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react"

import { cn } from "./cn"

const BOX = "h-7 rounded-button border bg-surface px-2 text-fs-body-sm text-ink disabled:bg-surface-subtle disabled:text-ink-soft"

type CellInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "className" | "aria-label" | "aria-invalid"> & {
  /** What the box is for. A box in a row of a table has no label of its own to read. */
  label: string
  /** The value was refused. */
  invalid?: boolean
  /** The value is read letter by letter: a name, a time. */
  mono?: boolean
  /** The width of the box, by what is typed into it. */
  width?: "number" | "time" | "name" | "wide" | "full"
}

const WIDTH = { number: "w-14 text-right tabular-nums", time: "w-24", name: "w-32", wide: "w-52", full: "w-full min-w-40" }

/** A box that a value is typed into, in a row of a table. */
export function CellInput({ label, invalid = false, mono = false, width = "name", ...rest }: CellInputProps) {
  return (
    <input
      {...rest}
      aria-label={label}
      aria-invalid={invalid ? true : undefined}
      className={cn(BOX, WIDTH[width], invalid ? "border-critical-fg" : "border-border-soft", mono && "font-mono tracking-mono")}
    />
  )
}

type CellSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "className" | "aria-label" | "aria-invalid"> & {
  /** What is chosen with it. */
  label: string
  /** The choice was refused. */
  invalid?: boolean
  /** `full` takes the width of the cell, and `wide` a width that a name of several words fits in. */
  width?: "auto" | "full" | "wide"
  children: ReactNode
}

/** A list that one of a few values is chosen from, in a row of a table. */
export function CellSelect({ label, invalid = false, width = "auto", children, ...rest }: CellSelectProps) {
  return (
    <select
      {...rest}
      aria-label={label}
      aria-invalid={invalid ? true : undefined}
      className={cn(BOX, "cursor-pointer pr-1", width === "full" && "w-full", width === "wide" ? "w-52" : "max-w-full", invalid ? "border-critical-fg" : "border-border-soft")}
    >
      {children}
    </select>
  )
}
