import type { ReactNode } from "react"
import { Link, type To } from "react-router"

import { formatInstant } from "~/format"

import { cn } from "./cn"
import { Icon } from "./icons"

const LINK = "text-brand underline-offset-2 hover:text-brand-deep hover:underline"

/** A link to another screen of the Zuke server. `plain` is for a link in a column that is not what its row is about. */
export function TextLink({ to, plain = false, children }: { to: To, plain?: boolean, children: ReactNode }) {
  return <Link to={to} className={cn(LINK, !plain && "font-semibold")}>{children}</Link>
}

/** A link that goes on to a screen with more of the part that it is beside, or back to the list that the screen is from. */
export function ArrowLink({ to, back = false, children }: { to: To, back?: boolean, children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-fs-body-sm font-semibold text-brand underline-offset-2 hover:text-brand-deep hover:underline">
      {back && <Icon name="chevron-left" />}
      {children}
      {!back && <Icon name="chevron-right" />}
    </Link>
  )
}

/** A link to another part of the screen that it is on: `to` is `#` and the id of the part. */
export function PartLink({ to, children }: { to: `#${string}`, children: ReactNode }) {
  return <a href={to} className={cn(LINK, "font-semibold")}>{children}</a>
}

/** A link to another site. It opens in a new tab, and says so. */
export function ExternalLink({ href, children }: { href: string, children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {children}
      <Icon name="external" size="sm" className="ml-1" />
      <span className="sr-only">(新しいタブで開きます)</span>
    </a>
  )
}

/** A value that is read letter by letter: an id, a path, the name of a host, a command. */
export function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono text-[0.93em] tracking-mono">{children}</span>
}

/** What stands in a cell or a line for a value that there is none of. */
export function Dash() {
  return <span className="text-ink-softer">–</span>
}

/** A time, in Japan time. Null is a time that has not come, drawn as a dash. */
export function Instant({ iso }: { iso: string | null }) {
  if (iso === null) return <Dash />
  return <time dateTime={iso} className="whitespace-nowrap tabular-nums">{formatInstant(iso)}</time>
}

/** Text that says less than the text beside it: a unit, a note, a count. */
export function Soft({ children }: { children: ReactNode }) {
  return <span className="text-ink-soft">{children}</span>
}
