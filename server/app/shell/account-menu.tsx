import { type RefObject, useEffect, useRef } from "react"
import { useLocation } from "react-router"

import { Icon } from "~/ui"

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

/**
 * Closes an open `<details>` when the reader presses Escape, presses outside
 * it, or goes to another screen. Without this, the panel closes only at a
 * second press of its control.
 */
function useDismissible(): RefObject<HTMLDetailsElement | null> {
  const box = useRef<HTMLDetailsElement>(null)
  const { key } = useLocation()

  useEffect(() => {
    if (box.current !== null) box.current.open = false
  }, [key])

  useEffect(() => {
    const onPress = (event: PointerEvent) => {
      const element = box.current
      if (element?.open !== true) return
      if (event.target instanceof Node && element.contains(event.target)) return
      element.open = false
    }
    const onKey = (event: KeyboardEvent) => {
      const element = box.current
      if (element?.open !== true || event.key !== "Escape") return
      element.open = false
      element.querySelector("summary")?.focus()
    }
    document.addEventListener("pointerdown", onPress)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("pointerdown", onPress)
      document.removeEventListener("keydown", onKey)
    }
  }, [])

  return box
}

const CIRCLE = "inline-flex size-8 cursor-pointer items-center justify-center rounded-pill bg-brand text-fs-body leading-none font-semibold text-white transition-colors hover:bg-brand-deep"

/**
 * The account of the reader, as a circle with the first letter of the name.
 * It opens a panel that says who is signed in, and signs out.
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
        <form method="post" action="/auth/logout">
          <button type="submit" className="flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-ink transition-colors hover:bg-brand-soft">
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
