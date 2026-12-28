import type { ReactNode } from "react"

import { Footer } from "./footer"
import { type Account, Header } from "./header"

interface ShellLayoutProps {
  account: Account | null | undefined
  children: ReactNode
}

/** The frame of every screen: the link that skips to the content, the header, and the footer around the screen. */
export function ShellLayout({ account, children }: ShellLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-fs-body leading-normal text-ink">
      <a
        href="#main"
        className="sr-only rounded-button border border-border-soft bg-surface px-3 py-1.5 text-fs-body-sm font-semibold text-ink focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
      >
        本文へ移動
      </a>
      <Header account={account} />
      <div className="flex flex-1 flex-col">{children}</div>
      <Footer />
    </div>
  )
}
