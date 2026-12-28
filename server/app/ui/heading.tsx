import type { ReactNode } from "react"

/**
 * The name of a screen: a brand rule and the title. The rule sits on the left
 * edge of the `padding="lg"` card that the heading is in, through the padding
 * of the card, and the title stays in line with the content of the card.
 */
export function PageHeading({ children }: { children: ReactNode }) {
  return (
    <h1 className="-ml-6 border-l-4 border-brand pl-5 text-fs-h1 leading-tight font-bold tracking-h1 text-ink">{children}</h1>
  )
}

/** The name of a part of a screen: the brand rule beside the title. */
export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="border-l-4 border-brand pl-2.5 text-fs-h2 leading-tight font-bold text-ink">{children}</h2>
  )
}

/** The sentence under a heading that says what the part is for. */
export function Lead({ children }: { children: ReactNode }) {
  return <p className="max-w-content-narrow text-fs-body-sm leading-relaxed text-ink-mid">{children}</p>
}
