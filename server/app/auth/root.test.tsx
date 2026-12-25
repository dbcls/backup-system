import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { describe, expect, it } from "vitest"

import App, { middleware } from "~/root"

/**
 * The guard only protects the routes it is in front of. The root is in front
 * of all of them, so what has to hold is that the root runs it and that a
 * refused write never reaches the route.
 */
describe("the root middleware", () => {
  async function run(request: Request, response = new Response("x")) {
    let reached = false
    const next = () => {
      reached = true
      return Promise.resolve(response)
    }
    const [guard] = middleware
    if (guard === undefined) throw new Error("the root has no middleware")
    const answer = await guard({ request, params: {}, context: {} } as never, next)
    if (!(answer instanceof Response)) throw new Error("the guard answered with no response")
    return { answer, reached }
  }

  function post(path: string, headers: Record<string, string> = {}): Request {
    return new Request(`https://zuke.example.jp${path}`, { method: "POST", headers })
  }

  it.each(["/auth/logout", "/admins", "/admins/invite.data"])("refuses a cross-site write to %s without reaching the route", async (path) => {
    const crossSite: Record<string, string>[] = [{ origin: "https://evil.example.jp" }, {}]
    for (const headers of crossSite) {
      const { answer, reached } = await run(post(path, headers))
      expect(answer.status).toBe(403)
      expect(reached).toBe(false)
    }
  })

  it("hands a same-origin write on to the route", async () => {
    expect((await run(post("/admins", { origin: "https://zuke.example.jp" }))).reached).toBe(true)
  })

  it("hands a write of the command line tool, with neither header, on to the API", async () => {
    expect((await run(post("/api/v1/scans", { authorization: "Bearer t" }))).reached).toBe(true)
  })

  it("keeps a response out of every cache, with its status and body as they were", async () => {
    const { answer } = await run(new Request("https://zuke.example.jp/"), Response.json(["a"], { status: 201 }))
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store")
    expect(answer.status).toBe(201)
    expect(await answer.json()).toEqual(["a"])
  })

  it("keeps out of every cache a response whose headers cannot be changed, and keeps its cookies", async () => {
    const { answer } = await run(new Request("https://zuke.example.jp/"), Response.redirect("https://zuke.example.jp/admins", 302))
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store")
    expect(answer.headers.get("Location")).toBe("https://zuke.example.jp/admins")

    const headers = new Headers()
    headers.append("Set-Cookie", "a=1")
    headers.append("Set-Cookie", "b=2")
    const signedIn = await run(new Request("https://zuke.example.jp/auth/callback"), new Response(null, { status: 302, headers }))
    expect(signedIn.answer.headers.getSetCookie()).toEqual(["a=1", "b=2"])
  })

  it("leaves the Cache-Control header of a response that already has one", async () => {
    const { answer } = await run(new Request("https://zuke.example.jp/"), new Response("x", { headers: { "Cache-Control": "no-cache" } }))
    expect(answer.headers.get("Cache-Control")).toBe("no-cache")
  })
})

describe("the header", () => {
  function render(actor: { name: string, accountName: string, isAdmin: boolean } | null): string {
    const Stub = createRoutesStub([{ path: "/", id: "root", Component: App as never }])
    return renderToStaticMarkup(<Stub initialEntries={["/"]} hydrationData={{ loaderData: { root: { actor } } }} />)
  }

  it("offers signing in to a reader who is not signed in", () => {
    const html = render(null)
    expect(html).toContain("href=\"/auth/login\"")
    expect(html).not.toContain("ログアウト")
    expect(html).not.toContain("href=\"/admins\"")
  })

  it("shows who is signed in and posts signing out", () => {
    const html = render({ name: "Curator", accountName: "ts-curator", isAdmin: false })
    expect(html).toContain("Curator (ts-curator)")
    expect(html).toMatch(/<form(?=[^>]*method="post")(?=[^>]*action="\/auth\/logout")/)
    expect(html).not.toContain("href=\"/admins\"")
    expect(html).not.toContain("href=\"/auth/login\"")
  })

  it("links an administrator to the list of administrators", () => {
    expect(render({ name: "Curator", accountName: "", isAdmin: true })).toContain("href=\"/admins\"")
  })
})
