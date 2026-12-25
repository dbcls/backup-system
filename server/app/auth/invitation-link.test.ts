import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { invitationPath, invitationStep, invitationTokenOf } from "./invitation-link"
import { newSessionToken } from "./session.server"

const TOKEN = "a".repeat(43)
const OTHER = "b".repeat(43)

/** Any value `newSessionToken` could make: 43 characters of base64url. */
const token = fc.stringMatching(/^[A-Za-z0-9_-]{43}$/)

describe("invitationTokenOf", () => {
  it("リンクの値を、先頭の # があってもなくても読む", () => {
    fc.assert(fc.property(token, (value) => {
      expect(invitationTokenOf(`#${value}`)).toBe(value)
      expect(invitationTokenOf(value)).toBe(value)
    }))
  })

  it("作成する値をそのまま読める", () => {
    const value = newSessionToken()
    expect(invitationTokenOf(`#${value}`)).toBe(value)
  })

  it("空・短い・長い・base64url でない文字を含む値は読まない", () => {
    for (const fragment of ["", "#", `#${TOKEN.slice(1)}`, `#${TOKEN}a`, `#${TOKEN.slice(1)}=`, `#${TOKEN.slice(1)}/`, `##${TOKEN.slice(1)}`, `# ${TOKEN.slice(1)}`]) {
      expect(invitationTokenOf(fragment), fragment).toBeNull()
    }
  })

  it("値の形でないものは、どんな文字列でも読まない", () => {
    fc.assert(fc.property(fc.string({ unit: "binary" }), (fragment) => {
      const read = invitationTokenOf(fragment)
      if (read !== null) expect(read).toMatch(/^[A-Za-z0-9_-]{43}$/)
    }))
  })
})

describe("invitationPath", () => {
  it("値をフラグメントに入れる。サーバに届くパスには値が入らない", () => {
    fc.assert(fc.property(token, (value) => {
      const url = new URL(invitationPath(value), "https://zuke.example.jp")
      expect(url.pathname + url.search).toBe("/admins/invite")
      expect(invitationTokenOf(url.hash)).toBe(value)
    }))
  })
})

describe("invitationStep", () => {
  it("ログインしていなければ、アドレスの値を残してログインへ進む", () => {
    expect(invitationStep(false, `#${TOKEN}`, null)).toEqual({ step: "sign-in", keep: TOKEN })
    expect(invitationStep(false, `#${TOKEN}`, OTHER)).toEqual({ step: "sign-in", keep: TOKEN })
  })

  /** A browser that refuses the session cookie would otherwise go round forever. */
  it("ログインしていなくても、アドレスに値が無ければログインへ進まない", () => {
    expect(invitationStep(false, "", TOKEN)).toEqual({ step: "none" })
    expect(invitationStep(false, "", null)).toEqual({ step: "none" })
    expect(invitationStep(false, "#broken", TOKEN)).toEqual({ step: "none" })
  })

  it("ログインしていれば、アドレスの値を送る。残した値より優先する", () => {
    expect(invitationStep(true, `#${TOKEN}`, null)).toEqual({ step: "accept", token: TOKEN, restore: false })
    expect(invitationStep(true, `#${TOKEN}`, OTHER)).toEqual({ step: "accept", token: TOKEN, restore: false })
  })

  it("ログインから戻って値がアドレスに無ければ、残した値をアドレスに戻して送る", () => {
    expect(invitationStep(true, "", TOKEN)).toEqual({ step: "accept", token: TOKEN, restore: true })
  })

  it("どこにも値が無いか、値の形でなければ何も送らない", () => {
    expect(invitationStep(true, "", null)).toEqual({ step: "none" })
    expect(invitationStep(true, "#", "broken")).toEqual({ step: "none" })
  })

  it("送る値は、アドレスか残した値のどちらかにあった値の形のものだけ", () => {
    fc.assert(fc.property(fc.boolean(), fc.oneof(fc.string({ unit: "binary" }), token.map((value) => `#${value}`)), fc.option(fc.oneof(fc.string({ unit: "binary" }), token)), (signedIn, fragment, kept) => {
      const next = invitationStep(signedIn, fragment, kept)
      if (next.step === "accept") {
        expect(signedIn).toBe(true)
        expect([invitationTokenOf(fragment), kept]).toContain(next.token)
        expect(next.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      }
      if (next.step === "sign-in") {
        expect(signedIn).toBe(false)
        expect(next.keep).toBe(invitationTokenOf(fragment))
      }
    }))
  })
})
