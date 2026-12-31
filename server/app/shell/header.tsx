import { Link, useLocation } from "react-router"

import { cn } from "~/ui"

import { type Account, AccountMenu, SignInCircle } from "./account-menu"

interface NavItem {
  label: string
  to: string
  /** The screens under the item: an address that starts with one of these marks the item as the open one. */
  under: string[]
}

const NAV: NavItem[] = [
  { label: "Services", to: "/", under: ["/services"] },
  { label: "Destinations", to: "/destinations", under: ["/destinations"] },
]

function isOpen(item: NavItem, pathname: string): boolean {
  if (pathname === item.to) return true
  return item.under.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

interface HeaderProps {
  /** Null is a reader who is not signed in. Undefined is a screen that could not find out. */
  account: Account | null | undefined
}

/**
 * The header of every screen: the name of the application, the two lists that
 * everybody who is signed in may open, and the account.
 */
export function Header({ account }: HeaderProps) {
  const { pathname } = useLocation()

  return (
    <header className="flex h-header shrink-0 items-center gap-6 border-b border-border-soft bg-surface px-header-gutter">
      <Link to="/" className="font-mono text-fs-brand font-medium tracking-brand text-ink hover:text-brand-deep">Zuke</Link>
      {account != null && (
        <nav aria-label="メイン" className="flex items-center gap-1">
          {NAV.map((item) => {
            const open = isOpen(item, pathname)
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={open ? "page" : undefined}
                className={cn("rounded-button px-3 py-1 text-fs-body", open ? "font-bold text-brand" : "font-medium text-ink-mid hover:text-ink")}
              >
                {item.label}
              </Link>
            )
          })}
        </nav>
      )}
      <div className="ml-auto flex items-center">
        {account === null && <SignInCircle />}
        {account != null && <AccountMenu account={account} />}
      </div>
    </header>
  )
}
