import { createStaticHandler, isRouteErrorResponse } from "react-router"
import { describe, expect, it } from "vitest"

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
  it("responds with 200", async () => {
    expect((await response("GET")).status).toBe(200)
  })

  it("responds with JSON", async () => {
    expect((await response("GET")).headers.get("Content-Type")).toBe("application/json")
  })

  it("reports ok with no checks and nothing else", async () => {
    expect(await (await response("GET")).json()).toStrictEqual({ ok: true, checks: [] })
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
