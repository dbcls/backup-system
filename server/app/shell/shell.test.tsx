import fc from "fast-check"
import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { describe, expect, it } from "vitest"

import { type Account, initialOf } from "./account-menu"
import { ShellLayout } from "./layout"

const OWNER: Account = { name: "Owner A", accountName: "owner-a", isAdmin: false }

function render(account: Account | null | undefined, bare = false): string {
  const Stub = createRoutesStub([{ path: "/", Component: () => <ShellLayout account={account} bare={bare}>本文</ShellLayout> }])
  return renderToStaticMarkup(<Stub initialEntries={["/"]} />)
}

describe("the letter of an account", () => {
  it.each([["owner-a", "O"], ["  zuke", "Z"], ["山田", "山"], ["𠮷野", "𠮷"], ["", "?"], ["   ", "?"]])("%j is drawn as %s", (name, letter) => {
    expect(initialOf(name)).toBe(letter)
  })

  it("is never empty, and never half of a character", () => {
    fc.assert(fc.property(fc.string({ unit: "binary" }), (name) => {
      const letter = initialOf(name)
      expect(letter).not.toBe("")
      expect(letter.isWellFormed()).toBe(true)
    }))
  })
})

describe("the header", () => {
  it("names an account that has no account name by its display name, once", () => {
    const html = render({ ...OWNER, accountName: "" })

    expect(html).toContain("aria-label=\"アカウント: Owner A\"")
    expect(html.match(/>Owner A</g)).toHaveLength(1)
  })

  it("leads an administrator, and nobody else, to the screens of the administrators", () => {
    expect(render({ ...OWNER, isAdmin: true })).toMatch(/<a[^>]*href="\/admins"[^>]*>(?:(?!<\/a>).)*Admin<\/a>/)
    for (const account of [OWNER, null, undefined]) expect(render(account)).not.toContain("href=\"/admins\"")
  })

  it("has the two lists in the header for everybody who is signed in, and for nobody else", () => {
    for (const account of [OWNER, { ...OWNER, isAdmin: true }]) {
      const nav = /<nav aria-label="メイン"[^>]*>(.*?)<\/nav>/.exec(render(account))?.[1] ?? ""
      expect([...nav.matchAll(/href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((found) => [found[1], found[2]])).toStrictEqual([["/", "Services"], ["/destinations", "Destinations"]])
    }
    expect(render(null)).not.toContain("aria-label=\"メイン\"")
  })

  it("offers the way in to somebody who is not, and neither when that is unknown", () => {
    expect(render(null)).toContain("href=\"/auth/login\"")
    expect(render(null)).not.toContain("/auth/logout")
    expect(render(undefined)).not.toContain("/auth/login")
    expect(render(undefined)).not.toContain("/auth/logout")
  })
})
