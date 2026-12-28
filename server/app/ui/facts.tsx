import type { ReactNode } from "react"

/** A list of names and their values, one pair on a line. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl>{children}</dl>
}

export function Fact({ name, children }: { name: string, children: ReactNode }) {
  return (
    <div className="grid grid-cols-fact-row gap-2.5 border-b border-brand-soft py-2 text-fs-body-sm last:border-b-0">
      <dt className="text-fs-label leading-relaxed text-ink-soft">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}
