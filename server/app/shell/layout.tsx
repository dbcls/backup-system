import type { ReactNode } from "react"

import type { Account } from "./account-menu"
import { Footer } from "./footer"
import { Header } from "./header"

interface ShellLayoutProps {
  account: Account | null | undefined
  /** The screen stands without the header: the screen to sign in on, which has nowhere else to go. */
  bare?: boolean
  children: ReactNode
}

/** The frame of every screen: the link that skips to the content, the header, and the footer around the screen. */
export function ShellLayout({ account, bare = false, children }: ShellLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col bg-surface-subtle text-fs-body leading-normal text-ink">
      <a
        href="#main"
        className="sr-only rounded-button border border-border-soft bg-surface px-3 py-1.5 text-fs-body-sm font-semibold text-ink focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50"
      >
        本文へ移動
      </a>
      {!bare && <Header account={account} />}
      <div className="flex flex-1 flex-col">{children}</div>
      <Footer />
    </div>
  )
}
