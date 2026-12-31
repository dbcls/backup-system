import { Link } from "react-router"

import { Icon, useDismissible } from "~/ui"

/** The person who is signed in, as the header shows them. */
export interface Account {
  name: string
  accountName: string
  isAdmin: boolean
}

/**
 * The letter that stands for an account: the first character of its name, in
 * upper case, so that it reads as a monogram. By code point, so that a
 * character outside the BMP is one letter.
 */
export function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? "?"
}

const CIRCLE = "inline-flex size-8 cursor-pointer items-center justify-center rounded-pill bg-brand text-fs-body leading-none font-semibold text-white transition-colors hover:bg-brand-deep"

const ITEM = "flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-ink transition-colors hover:bg-brand-soft"

/**
 * The account of the reader, as a circle with the first letter of the name.
 * It opens a panel that says who is signed in, leads an administrator to the
 * screens of the administrators, and signs out.
 *
 * It is a `<details>`, so the panel opens without script. Signing out leaves
 * the application for Keycloak, so it is a form of the document.
 */
export function AccountMenu({ account }: { account: Account }) {
  const box = useDismissible()
  const shown = account.accountName === "" ? account.name : account.accountName

  return (
    <details ref={box} className="relative">
      <summary aria-label={`アカウント: ${shown}`} title={shown} className={`${CIRCLE} list-none [&::-webkit-details-marker]:hidden`}>
        <span className="text-trim-cap">{initialOf(shown)}</span>
      </summary>
      <div className="absolute top-full right-0 z-20 mt-1.5 w-max min-w-44 overflow-hidden rounded-button border border-border-soft bg-surface text-fs-body-sm shadow-modal">
        <div className="border-b border-border-soft px-4 py-2.5">
          <span className="block text-fs-label text-ink-soft">ログイン中</span>
          <span className="font-semibold text-ink">{shown}</span>
          {account.name !== shown && <span className="block text-fs-label text-ink-mid">{account.name}</span>}
        </div>
        {account.isAdmin && (
          <Link to="/admins" className={ITEM}>
            <Icon name="shield" className="text-ink-soft" />
            Admin
          </Link>
        )}
        <form method="post" action="/auth/logout">
          <button type="submit" className={ITEM}>
            <Icon name="log-out" className="text-ink-soft" />
            ログアウト
          </button>
        </form>
      </div>
    </details>
  )
}

/** The way to sign in, in the place that the account has once the reader is signed in. */
export function SignInCircle() {
  return (
    <a href="/auth/login" aria-label="ログイン" title="ログイン" className={CIRCLE}>
      <Icon name="log-in" />
    </a>
  )
}
