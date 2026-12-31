import { type ReactNode, useCallback, useEffect, useRef, useSyncExternalStore } from "react"
import { Link } from "react-router"

import { formatNumber } from "~/format"

import { cn } from "./cn"
import { Icon } from "./icons"

const PANE_KEY = "zuke.refine"
const PANE_ID = "refine"
const listeners = new Set<() => void>()

/** A browser that keeps nothing for the site raises an error here. The pane is open then. */
function readOpen(): boolean {
  try {
    return window.sessionStorage.getItem(PANE_KEY) !== "closed"
  } catch {
    return true
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Whether the pane of the conditions is open. It is not in the address: it
 * changes no row, so a list that is given to somebody else does not say it.
 */
function usePaneOpen(): [boolean, () => void] {
  const open = useSyncExternalStore(subscribe, readOpen, () => true)
  const toggle = useCallback(() => {
    try {
      window.sessionStorage.setItem(PANE_KEY, readOpen() ? "closed" : "open")
    } catch {
      return
    }
    for (const listener of listeners) listener()
  }, [])
  return [open, toggle]
}

interface RefinedListProps {
  /** The conditions, in the pane on the left. */
  pane: ReactNode
  /** How many conditions there are. A closed pane shows the number, so that a short list does not read as the whole one. */
  conditions: number
  /** How the rows are shown, over the table. */
  tools: ReactNode
  /** The way to the other pages, under the table. */
  pages: ReactNode
  /** The list that the reader asked for is on its way. */
  busy: boolean
  children: ReactNode
}

/** A list beside the pane that narrows it. The pane closes, and gives its width to the list. */
export function RefinedList({ pane, conditions, tools, pages, busy, children }: RefinedListProps) {
  const [open, toggle] = usePaneOpen()
  const control = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  // The button that was pressed is gone: the one that takes the step back gets the focus.
  useEffect(() => {
    if (pressed.current) control.current?.focus()
    pressed.current = false
  }, [open])
  const press = () => {
    pressed.current = true
    toggle()
  }
  return (
    <div aria-busy={busy} className={cn("grid items-start gap-x-6 gap-y-6 transition-opacity", open && "lg:grid-cols-refine", busy && "opacity-60")}>
      {open && (
        <section id={PANE_ID} tabIndex={-1} aria-label="絞り込み">
          <div className="flex h-9 items-center justify-between border-b border-border-soft">
            <h2 className="border-l-4 border-brand pl-2.5 text-fs-body leading-tight font-bold text-ink">絞り込み</h2>
            <button ref={control} type="button" aria-expanded="true" onClick={press} className="inline-flex cursor-pointer items-center gap-0.5 text-fs-body-sm font-semibold text-brand hover:text-brand-deep hover:underline">
              <Icon name="chevron-left" />
              非表示
            </button>
          </div>
          <div className="mt-3.5 flex flex-col gap-4.5">{pane}</div>
        </section>
      )}
      <div className="min-w-0">
        <div className="flex min-h-9 flex-wrap items-center gap-x-5 gap-y-2 pb-1.5 text-fs-body-sm text-ink-soft">
          {!open && (
            <button
              ref={control}
              type="button"
              aria-expanded="false"
              aria-label={conditions === 0 ? "絞り込みを表示" : `絞り込みを表示 (${conditions} 件を適用中)`}
              title="絞り込みを表示"
              onClick={press}
              className="inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-tag border border-brand bg-surface px-2 font-semibold text-brand transition-colors hover:bg-brand-soft"
            >
              <Icon name="filter" />
              {conditions > 0 && <span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-pill bg-brand px-1 text-fs-micro leading-none text-white tabular-nums">{conditions}</span>}
            </button>
          )}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-5 gap-y-2">{tools}</div>
        </div>
        {children}
        <div className="flex justify-end pt-2">{pages}</div>
      </div>
    </div>
  )
}

/** One thing that a list is narrowed by, with its choices. */
export function RefineGroup({ label, children }: { label: string, children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-fs-label font-semibold text-ink-soft">{label}</legend>
      <div className="flex flex-col pl-2">{children}</div>
    </fieldset>
  )
}

interface RefineChoiceProps {
  name: string
  value: string
  checked: boolean
  /** How many rows the choice would list. */
  count: number
  onChange: () => void
  children: ReactNode
}

/** A choice of a `RefineGroup`: a box, what it stands for, and how many rows it would list. */
export function RefineChoice({ name, value, checked, count, onChange, children }: RefineChoiceProps) {
  return (
    <label className="-ml-2 flex cursor-pointer items-center gap-2 rounded-button py-1 pl-2 text-fs-body-sm leading-snug text-ink transition-colors hover:bg-brand-soft">
      <input type="checkbox" name={name} value={value} checked={checked} onChange={onChange} className="size-4 shrink-0 cursor-pointer accent-brand" />
      <span className="min-w-0 break-words">{children}</span>
      <span className="ml-auto pl-1 text-fs-label text-ink-soft tabular-nums">{formatNumber(count)}</span>
    </label>
  )
}

export interface Condition {
  /** What the condition is about. */
  about: string
  value: string
  /** The address of the list without the condition. */
  without: string
}

/** The conditions that narrow a list, each with the way to take it back. */
export function Conditions({ items, clear }: { items: Condition[], clear: string }) {
  const pressed = useRef(false)
  // A condition that is taken back goes away with its link: the focus stays in the pane.
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) document.getElementById(PANE_ID)?.focus({ preventScroll: true })
    pressed.current = false
  }, [items.length])
  const press = () => {
    pressed.current = true
  }

  if (items.length === 0) return null
  return (
    <div>
      <p className="mb-1.5 flex justify-between text-fs-label font-semibold text-ink-soft">
        適用中
        <Link to={clear} preventScrollReset onClick={press} className="text-brand hover:text-brand-deep hover:underline">全て解除</Link>
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((one) => (
          <li key={one.without} className="max-w-full">
            <Link
              to={one.without}
              preventScrollReset
              onClick={press}
              title={`${one.about}「${one.value}」を解除`}
              className="flex min-h-6.5 items-center gap-1.5 rounded-button border border-border-soft bg-surface px-2.5 py-1 text-fs-body-sm leading-tight text-ink transition-colors hover:border-brand hover:bg-brand-soft"
            >
              <span className="shrink-0 text-ink-soft">{one.about}</span>
              <span className="min-w-0 break-all">{one.value}</span>
              <Icon name="close" className="text-ink-soft" />
              <span className="sr-only">を解除</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
