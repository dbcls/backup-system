/**
 * Signing in, registering a service and signing out, against the running Zuke
 * server and the Keycloak of the development environment. The test walks the
 * pages with plain requests, as a browser would send them.
 */

import { inArray } from "drizzle-orm"
import { afterAll, describe, expect, it } from "vitest"

import { closePool, getDb, getOwnerDb } from "~/db/client.server"
import { event, service } from "~/db/schema"

const APP = process.env.ZUKE_PUBLIC_URL ?? ""

/**
 * The services that the tests registered. The test runs against the
 * development database, so it takes away the rows that it made.
 */
const registered: string[] = []

afterAll(async () => {
  if (registered.length > 0) {
    await getDb().delete(service).where(inArray(service.id, registered))
    // Only the owner of the schema can remove a record of an operation.
    await getOwnerDb().delete(event).where(inArray(event.subjectId, registered))
  }
  await closePool()
})

/** The cookies of one browser, by host. */
class Browser {
  private readonly cookies = new Map<string, Map<string, string>>()

  private keep(url: string, response: Response): void {
    const host = new URL(url).host
    const held = this.cookies.get(host) ?? new Map<string, string>()
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = cookie.split(";")
      const cut = pair.indexOf("=")
      const name = pair.slice(0, cut).trim()
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))
      if (expired) held.delete(name)
      else held.set(name, pair.slice(cut + 1))
    }
    this.cookies.set(host, held)
  }

  has(url: string, name: string): boolean {
    return this.cookies.get(new URL(url).host)?.has(name) ?? false
  }

  /** One request, with the cookies of its host and without following a redirect. */
  async send(url: string, init: { method?: string, form?: Record<string, string>, origin?: string } = {}): Promise<Response> {
    const headers = new Headers()
    const held = this.cookies.get(new URL(url).host)
    if (held !== undefined && held.size > 0) headers.set("cookie", [...held].map(([name, value]) => `${name}=${value}`).join("; "))
    if (init.origin !== undefined) headers.set("origin", init.origin)
    const response = await fetch(url, {
      method: init.method ?? (init.form === undefined ? "GET" : "POST"),
      redirect: "manual",
      headers,
      body: init.form === undefined ? undefined : new URLSearchParams(init.form),
    })
    this.keep(url, response)
    return response
  }

  /** Signs in as a user of the development realm, whose password is the user name. */
  async signIn(username: string, redirect: string): Promise<Response> {
    const start = await this.send(`${APP}/auth/login?${new URLSearchParams({ redirect }).toString()}`)
    const keycloak = start.headers.get("location") ?? ""
    const page = await (await this.send(keycloak)).text()
    const action = /<form[^>]*action="([^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&")
    if (action === undefined) throw new Error("the page of Keycloak has no form")
    const accepted = await this.send(action, { form: { username, password: username } })
    return this.send(accepted.headers.get("location") ?? "")
  }
}

describe("signing in with the Keycloak of the development environment", () => {
  it("sends somebody who is not signed in to Keycloak, with PKCE", async () => {
    const response = await new Browser().send(`${APP}/services/new`)
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("/auth/login?redirect=%2Fservices%2Fnew")

    const start = await new Browser().send(`${APP}/auth/login`)
    const asked = new URL(start.headers.get("location") ?? "")
    expect(asked.origin + asked.pathname).toBe(`${process.env.ZUKE_AUTH_ISSUER_URL ?? ""}/protocol/openid-connect/auth`)
    expect(asked.searchParams.get("redirect_uri")).toBe(`${APP}/auth/callback`)
    expect(asked.searchParams.get("code_challenge_method")).toBe("S256")
  })

  it("signs in, registers a service, reads its configuration file, and signs out", async () => {
    const browser = new Browser()

    const back = await browser.signIn("zuke-owner-a", "/services/new")
    expect(back.status).toBe(302)
    expect(back.headers.get("location")).toBe("/services/new")
    expect(browser.has(APP, "zuke_session")).toBe(true)
    expect(browser.has(APP, "zuke_login")).toBe(false)

    const front = await (await browser.send(`${APP}/`)).text()
    expect(front).toContain("Owner A Zuke (zuke-owner-a)")

    const label = `live test ${new Date().toISOString()}`
    const made = await browser.send(`${APP}/services/new`, { form: { label, backup: "yes" }, origin: APP })
    expect(made.status).toBe(302)
    // Registering goes on to the steps that put zuke on a host.
    const steps = made.headers.get("location") ?? ""
    expect(steps).toMatch(/^\/services\/[0-9a-f-]{36}\/setup$/)
    const address = steps.replace(/\/setup$/, "")
    registered.push(address.replace("/services/", ""))

    const file = await browser.send(`${APP}${address}/zuke.json`)
    expect(file.status).toBe(200)
    const config = await file.json() as { service: { id: string, label: string }, server: { url: string, token: string } }
    expect(config.service).toStrictEqual({ id: address.replace("/services/", ""), label })
    expect(config.server.url).toBe(APP)
    expect(config.server.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    // Another person does not see the service.
    const other = new Browser()
    await other.signIn("zuke-owner-b", "/")
    expect((await other.send(`${APP}${address}`)).status).toBe(404)

    const out = await browser.send(`${APP}/auth/logout`, { method: "POST", origin: APP })
    expect(out.status).toBe(302)
    expect(new URL(out.headers.get("location") ?? "").pathname).toMatch(/\/protocol\/openid-connect\/logout$/)
    expect(browser.has(APP, "zuke_session")).toBe(false)
    expect((await browser.send(`${APP}${address}`)).status).toBe(302)
  })

  it("refuses a write that another site sends with the cookie of somebody signed in", async () => {
    const browser = new Browser()
    await browser.signIn("zuke-owner-a", "/")

    const refused = await browser.send(`${APP}/services/new`, { form: { label: "from another site" }, origin: "http://other.example" })
    expect(refused.status).toBe(403)

    const front = await (await browser.send(`${APP}/`)).text()
    expect(front).not.toContain("from another site")
  })

  it("does not start a session for a wrong password", async () => {
    const browser = new Browser()
    const start = await browser.send(`${APP}/auth/login`)
    const page = await (await browser.send(start.headers.get("location") ?? "")).text()
    const action = /<form[^>]*action="([^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&") ?? ""

    const refused = await browser.send(action, { form: { username: "zuke-owner-a", password: "wrong" } })

    expect(refused.headers.get("location")).toBeNull()
    expect(browser.has(APP, "zuke_session")).toBe(false)
  })
})
