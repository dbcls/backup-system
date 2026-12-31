import type { ReactNode } from "react"
import { Link } from "react-router"

import { formatNumber } from "~/format"

import { buttonClass } from "./button"
import { cn } from "./cn"
import { Icon } from "./icons"

interface PagerProps {
  /** The open page, from 1. */
  page: number
  perPage: number
  total: number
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

/** Which rows of a list are shown, and the links to the page before and the page after. */
export function Pager({ page, perPage, total }: PagerProps) {
  const { first, last } = pageRange(page, perPage, total)
  const step = (to: number, content: ReactNode, on: boolean) => on
    ? <Link to={to === 1 ? "." : `?page=${to}`} className={buttonClass("secondary", "sm")}>{content}</Link>
    : <span aria-disabled="true" className={cn(buttonClass("secondary", "sm"), "cursor-not-allowed opacity-55")}>{content}</span>

  return (
    <div className="flex items-center justify-end gap-3 text-fs-label text-ink-soft">
      <span className="font-mono tracking-mono">{`${formatNumber(first)}–${formatNumber(last)} / ${formatNumber(total)}`}</span>
      <span className="flex gap-1">
        {step(page - 1, (
          <>
            <Icon name="chevron-left" />
            <span className="text-trim-cap">前へ</span>
          </>
        ), page > 1)}
        {step(page + 1, (
          <>
            <span className="text-trim-cap">次へ</span>
            <Icon name="chevron-right" />
          </>
        ), last < total)}
      </span>
    </div>
  )
}
