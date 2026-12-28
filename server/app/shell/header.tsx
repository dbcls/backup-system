import { Link, useLocation } from "react-router"

import { Button, buttonClass, cn, Icon } from "~/ui"

/** The person who is signed in, as the header shows them. */
export interface Account {
  name: string
  accountName: string
  isAdmin: boolean
}

interface NavItem {
  label: string
  to: string
  /** The screens under the item: an address that starts with one of these marks the item as the open one. */
  under: string[]
  /** Only an administrator may open the screen. */
  admin: boolean
}

const NAV: NavItem[] = [
  { label: "サービス", to: "/", under: ["/services"], admin: false },
  { label: "保存先", to: "/destinations", under: ["/destinations"], admin: false },
  { label: "管理者", to: "/admins", under: ["/admins"], admin: true },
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
 * The header of every screen: the name of the application, the screens that
 * the reader may open, and who is signed in.
 *
 * Signing in and out leave the application for Keycloak, so both are requests
 * of the whole document and not client navigations.
 */
export function Header({ account }: HeaderProps) {
  const { pathname } = useLocation()

  return (
    <header className="flex h-header shrink-0 items-center gap-6 border-b border-border-soft bg-surface px-header-gutter">
      <Link to="/" className="font-mono text-fs-brand font-medium tracking-brand text-ink hover:text-brand-deep">Zuke</Link>
      {account != null && (
        <nav aria-label="メイン" className="flex items-center gap-1">
          {NAV.filter((item) => !item.admin || account.isAdmin).map((item) => {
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
      <div className="ml-auto flex items-center gap-3">
        {account === null && (
          <a href="/auth/login" className={buttonClass("secondary", "sm")}>
            <Icon name="user" />
            ログイン
          </a>
        )}
        {account != null && (
          <>
            <span className="inline-flex items-center gap-1.5 text-fs-body-sm text-ink-mid">
              <Icon name="user" />
              {account.accountName === "" ? account.name : `${account.name} (${account.accountName})`}
            </span>
            <form method="post" action="/auth/logout">
              <Button>ログアウト</Button>
            </form>
          </>
        )}
      </div>
    </header>
  )
}
