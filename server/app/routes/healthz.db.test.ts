import { createStaticHandler, isRouteErrorResponse } from "react-router"
import { afterEach, describe, expect, it, vi } from "vitest"

import { closePool } from "~/db/client.server"

import * as healthz from "./healthz"

/**
 * The request goes through React Router's handler for a resource route, which
 * chooses between the module's `loader` and `action` by the method.
 */
function request(method: string): Promise<unknown> {
  const handler = createStaticHandler([{ id: "healthz", path: "/healthz", ...healthz }])
  return handler.queryRoute(new Request("http://localhost/healthz", { method }))
}

async function response(method: string): Promise<Response> {
  const answer = await request(method)
  if (!(answer instanceof Response)) throw new Error("the route did not answer with a Response")
  return answer
}

describe("the healthz route", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("responds with 200 and the database check when the database answers", async () => {
    const answer = await response("GET")

    expect(answer.status).toBe(200)
    expect(answer.headers.get("Content-Type")).toBe("application/json")
    expect(await answer.json()).toStrictEqual({ ok: true, checks: [{ name: "database", ok: true }] })
  })

  it("responds with 503 and no detail when the database does not answer", async () => {
    const configured = process.env.ZUKE_DATABASE_URL ?? ""
    const unreachable = new URL(configured)
    unreachable.port = "1"
    await closePool()
    vi.stubEnv("ZUKE_DATABASE_URL", unreachable.toString())
    vi.spyOn(console, "error").mockImplementation(() => undefined)

    const answer = await response("GET")
    await closePool()

    expect(answer.status).toBe(503)
    expect(await answer.json()).toStrictEqual({ ok: false, checks: [{ name: "database", ok: false }] })
  })

  // Only POST, PUT, PATCH and DELETE go to an action.
  it.each(["HEAD", "OPTIONS"])("responds to %s with 200, as to GET", async (method) => {
    expect((await response(method)).status).toBe(200)
  })

  it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses %s with 405", async (method) => {
    const refusal: unknown = await request(method).then(
      () => { throw new Error(`${method} was answered`) },
      (error: unknown) => error,
    )

    expect(isRouteErrorResponse(refusal) && refusal.status).toBe(405)
  })
})
