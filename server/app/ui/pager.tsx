import type { ReactNode } from "react"
import { Link } from "react-router"

import { formatNumber } from "~/format"

import { cn } from "./cn"
import { Icon } from "./icons"

interface PagerProps {
  /** The open page, from 1. */
  page: number
  /** Null for a list that is on one page, whatever its length. */
  perPage: number | null
  total: number
  /** The address of a page. */
  at?: (page: number) => string
}

/** The first and the last row of a page, from 1. Both are 0 when there is no row. */
export function pageRange(page: number, perPage: number, total: number): { first: number, last: number } {
  if (total <= 0) return { first: 0, last: 0 }
  const first = Math.min((page - 1) * perPage + 1, total)
  return { first, last: Math.min(page * perPage, total) }
}

/** The page that an address asks for with `?page=`: a whole number from 1, or 1 for anything else. */
export function pageOf(url: URL): number {
  const asked = url.searchParams.get("page") ?? ""
  if (!/^[1-9]\d{0,8}$/.test(asked)) return 1
  return Number(asked)
}

/**
 * The pages that a list offers: the first, the last, the two on each side of
 * the open one, and pages that are twice as far away each time. Every page is
 * a few steps from every other one, and the row stays short.
 */
export function offeredPages(page: number, count: number): number[] {
  if (count < 1) return []
  const open = Math.min(Math.max(page, 1), count)
  const offered = new Set([1, open, count])
  for (const away of [1, 2]) {
    if (open - away > 1) offered.add(open - away)
    if (open + away < count) offered.add(open + away)
  }
  for (let away = 5; away < count; away = away * 2 + 1) {
    if (open - away > 1) offered.add(open - away)
    if (open + away < count) offered.add(open + away)
  }
  return [...offered].sort((a, b) => a - b)
}

const CELL = "inline-flex h-7 min-w-7 items-center justify-center rounded-tag border px-1.5 leading-none tabular-nums transition-colors"
const STEP = cn(CELL, "border-border-soft bg-surface text-brand hover:border-brand hover:bg-brand-soft")

function plainAddress(page: number): string {
  return page === 1 ? "." : `?page=${page}`
}

/** Which rows of a list are shown, of how many, and the links to the other pages. A list on one page has no link. */
export function Pager({ page, perPage, total, at = plainAddress }: PagerProps) {
  const { first, last } = pageRange(page, perPage ?? Math.max(1, total), total)
  const count = perPage === null ? 1 : Math.ceil(total / perPage)
  const arrow = (to: number, name: string, content: ReactNode) => to >= 1 && to <= count && (
    <Link to={at(to)} aria-label={name} title={name} className={STEP}>{content}</Link>
  )

  return (
    <div className="flex min-h-7 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-fs-body-sm text-ink-soft">
      <span className="tabular-nums">{total <= 0 ? "0 件" : `${formatNumber(first)}–${formatNumber(last)} / ${formatNumber(total)} 件`}</span>
      {count > 1 && (
        <nav aria-label="ページ" className="flex flex-wrap items-center gap-1">
          {arrow(page - 1, "前のページ", <Icon name="chevron-left" />)}
          {offeredPages(page, count).map((one) => (
            <Link
              key={one}
              to={at(one)}
              aria-current={one === page ? "page" : undefined}
              className={one === page ? cn(CELL, "border-brand bg-brand font-semibold text-white") : STEP}
            >
              {formatNumber(one)}
            </Link>
          ))}
          {arrow(page + 1, "次のページ", <Icon name="chevron-right" />)}
        </nav>
      )}
    </div>
  )
}
