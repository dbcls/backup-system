import { gzipSync } from "node:zlib"

import { eq } from "drizzle-orm"
import { type ActionFunction, createStaticHandler } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { newServiceToken } from "~/api/token.server"
import { closePool, getDb } from "~/db/client.server"
import { emptyDatabase } from "~/db/_empty.server"
import { seedService, type SeededService } from "~/db/_seed.server"
import { hostConfig, run, scan, service as serviceRow } from "~/db/schema"

import * as runs from "./api-v1-runs"
import * as scans from "./api-v1-scans"

const RUN = "11111111-1111-4111-8111-111111111111"

// The generated types of an action name the parameters of its own address;
// the handler takes the general type.
const handler = createStaticHandler([
  { id: "scans", path: "/api/v1/scans", loader: scans.loader, action: scans.action as ActionFunction },
  { id: "runs", path: "/api/v1/runs/:id", loader: runs.loader, action: runs.action as ActionFunction },
])

type Body = string | Uint8Array | ReadableStream<Uint8Array>

/** A body as a connection brings it: a stream of bytes. */
function streamOf(body: Body): ReadableStream<Uint8Array> {
  if (body instanceof ReadableStream) return body
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body
  return new ReadableStream({
    start(controller) {
      if (bytes.length > 0) controller.enqueue(bytes)
      controller.close()
    },
  })
}

/** The request as `zuke` sends it: a bearer token, and neither a cookie nor an `Origin`. */
async function send(method: string, path: string, token: string | null, body?: Body, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request(`http://zuke.example.org${path}`, {
    method,
    headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...headers },
    ...(body === undefined ? {} : { body: streamOf(body), duplex: "half" }),
  })
  const answer: unknown = await handler.queryRoute(request)
  if (!(answer instanceof Response)) throw new Error("the route did not answer with a Response")
  return answer
}

async function errorOf(response: Response): Promise<string> {
  const body = await response.json() as { error?: unknown }
  if (typeof body.error !== "string" || body.error === "") throw new Error("the response has no error message")
  return body.error
}

function start(serviceId: string): Record<string, unknown> {
  return {
    zuke_version: "1.2.3",
    host: "host-a",
    policy: "daily",
    status: "running",
    started_at: "2026-12-24T03:15:00Z",
    config: { service: { id: serviceId, label: "a service" }, policies: [{ name: "daily", destination: { name: "object-storage", type: "s3" } }] },
  }
}

function scanBody(root = "/path/to/data", directories = ["a"]): Uint8Array {
  const lines = [
    JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host: "host-a", root, scanned_at: "2026-12-24T03:15:00Z" }),
    ...[...directories, "."].map((path) => JSON.stringify({ path, files: 1, size: 10, changed: { "1d": 1, "7d": 2, "30d": 3 } })),
  ]
  return gzipSync(lines.join("\n") + "\n")
}

let service: SeededService

beforeEach(async () => {
  await emptyDatabase()
  service = await seedService()
  vi.stubEnv("ZUKE_PUBLIC_URL", "https://zuke.example.org")
  vi.stubEnv("ZUKE_SCAN_MAX_DIRECTORIES", "3")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("PUT /api/v1/runs/<id>", () => {
  const put = (token: string | null, body: unknown, id = RUN) =>
    send("PUT", `/api/v1/runs/${id}`, token, typeof body === "string" ? body : JSON.stringify(body), { "Content-Type": "application/json" })

  it("stores the start and answers 204", async () => {
    const response = await put(service.token, start(service.id))

    expect(response.status).toBe(204)
    expect(await getDb().select({ id: run.id, status: run.status }).from(run)).toStrictEqual([{ id: RUN, status: "running" }])
    expect(await getDb().select({ host: hostConfig.host }).from(hostConfig)).toStrictEqual([{ host: "host-a" }])
  })

  it("answers 204 again and stores nothing more when the same request arrives again", async () => {
    await put(service.token, start(service.id))

    expect((await put(service.token, start(service.id))).status).toBe(204)
    expect(await getDb().select({ id: run.id }).from(run)).toHaveLength(1)
  })

  it("reads the id of the address in any case as the same run", async () => {
    await put(service.token, start(service.id), RUN.toUpperCase())

    expect(await getDb().select({ id: run.id }).from(run)).toStrictEqual([{ id: RUN }])
  })

  it.each([
    ["no token", () => null],
    ["a token that no service has", () => newServiceToken()],
    ["the id of the service in place of the token", () => service.id],
  ])("answers 401 to %s and stores nothing", async (_what, token) => {
    const response = await put(token(), start(service.id))

    expect(response.status).toBe(401)
    expect(await errorOf(response)).not.toContain(service.token)
    expect(await getDb().select().from(run)).toHaveLength(0)
  })

  it("answers 401 before it reads a body that is wrong", async () => {
    expect((await put(null, "{")).status).toBe(401)
  })

  it("answers 403 when the configuration file is of another service, and stores nothing for either", async () => {
    const other = await seedService("another")

    const response = await put(service.token, start(other.id))

    expect(response.status).toBe(403)
    expect(await errorOf(response)).toMatch(/another service/)
    expect(await getDb().select().from(run)).toHaveLength(0)
    expect(await getDb().select().from(hostConfig)).toHaveLength(0)
  })

  it("accepts the id of the service in the configuration file in upper case", async () => {
    const body = start(service.id)
    body.config = { service: { id: service.id.toUpperCase() } }

    expect((await put(service.token, body)).status).toBe(204)
  })

  it.each([
    ["a body that is not JSON", "{"],
    ["an empty body", ""],
    ["a body that is JSON text", "\"running\""],
    ["a start without the host", JSON.stringify({ zuke_version: "1", policy: "daily", status: "running", started_at: "2026-12-24T03:15:00Z", config: { service: { id: "x" } } })],
  ])("answers 400 to %s with a message", async (_what, body) => {
    const response = await put(service.token, body)

    expect(response.status).toBe(400)
    await errorOf(response)
    expect(await getDb().select().from(run)).toHaveLength(0)
  })

  it.each([
    ["in a value", { service: { id: "" }, before: [{ command: ["/bin/echo", "a\u0000b"] }] }],
    ["in a name", { "service": { id: "" }, "a\u0000b": 1 }],
    ["deep inside", { service: { id: "" }, policies: [{ sources: [{ exclude: ["x", ["y", { z: "\u0000" }]] }] }] }],
  ])("answers 400 to a configuration with a NUL character %s, which the database cannot store", async (_what, config) => {
    const body = { ...start(service.id), config: { ...config, service: { id: service.id } } }

    const response = await put(service.token, body)

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatch(/^config: /)
    expect(await getDb().select().from(run)).toHaveLength(0)
  })

  it.each([
    ["the year 0", "0000-01-01T00:00:00Z"],
    ["a time whose offset puts it before the year 1", "0001-01-01T00:00:00+01:00"],
    ["a time whose offset puts it in the year 10000", "9999-12-31T23:59:59-23:59"],
  ])("answers 400 to a start at %s, which the database cannot store", async (_what, startedAt) => {
    const response = await put(service.token, { ...start(service.id), started_at: startedAt })

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatch(/^started_at: /)
  })

  it("answers 400 to a configuration with half of a surrogate pair, which the database cannot store", async () => {
    const body = JSON.stringify(start(service.id)).replace("\"label\":\"a service\"", "\"label\":\"a \\ud800 service\"")

    const response = await put(service.token, body)

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatch(/^config: /)
  })

  it("stores the earliest and the latest time that it accepts", async () => {
    expect((await put(service.token, { ...start(service.id), started_at: "1970-01-01T00:00:00Z" })).status).toBe(204)
    expect((await put(service.token, { ...start(service.id), started_at: "9998-12-31T23:59:59Z" }, "22222222-2222-4222-8222-222222222222")).status).toBe(204)

    expect((await getDb().select({ startedAt: run.startedAt }).from(run).orderBy(run.startedAt)).map((row) => row.startedAt.toISOString())).toStrictEqual([
      "1970-01-01T00:00:00.000Z",
      "9998-12-31T23:59:59.000Z",
    ])
  })

  it("answers 500 in the form of the API when the database fails, and logs no value of the request", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const configured = new URL(process.env.ZUKE_DATABASE_URL ?? "")
    configured.port = "1"
    await closePool()
    vi.stubEnv("ZUKE_DATABASE_URL", configured.toString())

    const response = await put(service.token, start(service.id))
    await closePool()
    vi.unstubAllEnvs()

    expect(response.status).toBe(500)
    expect(response.headers.get("Content-Type")).toContain("application/json")
    expect(await errorOf(response)).toBe("the Zuke server could not store the request")
    expect(JSON.stringify(logged.mock.calls)).not.toContain(service.token)
    logged.mockRestore()
  })

  it("answers 400 to a body of more than 1 MiB", async () => {
    const body = { ...start(service.id), padding: "x".repeat(1024 * 1024) }

    expect((await put(service.token, body)).status).toBe(400)
  })

  it("answers 400 to a body that is not UTF-8", async () => {
    const response = await send("PUT", `/api/v1/runs/${RUN}`, service.token, Uint8Array.of(0x7b, 0xff, 0x7d))

    expect(response.status).toBe(400)
  })

  it.each(["not-a-uuid", "11111111-1111-4111-8111-11111111111", "11111111111141118111111111111111", `${RUN}0`])(
    "answers 400 to the id %s",
    async (id) => {
      const response = await put(service.token, start(service.id), id)

      expect(response.status).toBe(400)
      expect(await errorOf(response)).toMatch(/UUID/)
    },
  )

  it.each(["POST", "PATCH", "DELETE"])("answers 405 to %s", async (method) => {
    const response = await send(method, `/api/v1/runs/${RUN}`, service.token, JSON.stringify(start(service.id)))

    expect(response.status).toBe(405)
    expect(response.headers.get("Allow")).toBe("PUT")
  })

  it.each(["GET", "HEAD"])("answers 405 to %s", async (method) => {
    const response = await send(method, `/api/v1/runs/${RUN}`, service.token)

    expect(response.status).toBe(405)
    expect(response.headers.get("Allow")).toBe("PUT")
  })
})

describe("POST /api/v1/scans", () => {
  const post = (token: string | null, body: Uint8Array | undefined, headers: Record<string, string> = {}, stream?: ReadableStream<Uint8Array>) =>
    send("POST", "/api/v1/scans", token, stream ?? body, { "Content-Type": "application/x-ndjson", "Content-Encoding": "gzip", ...headers })

  it("stores the result and answers with the address of the page of the service", async () => {
    const response = await post(service.token, scanBody())

    expect(response.status).toBe(200)
    expect(await response.json()).toStrictEqual({ url: `https://zuke.example.org/services/${service.id}/plan` })
    expect(await getDb().select({ root: scan.root, directories: scan.directories }).from(scan).where(eq(scan.serviceId, service.id))).toStrictEqual([
      { root: "/path/to/data", directories: 2 },
    ])
  })

  it("gives the same answer and stores nothing more when the same result arrives again", async () => {
    const first = await post(service.token, scanBody())
    const [stored] = await getDb().select().from(scan)

    const second = await post(service.token, scanBody())

    expect(second.status).toBe(200)
    expect(await second.json()).toStrictEqual(await first.json())
    expect(await getDb().select().from(scan)).toStrictEqual([stored])
  })

  it.each([
    ["no token", () => null],
    ["a token that no service has", () => newServiceToken()],
  ])("answers 401 to %s and stores nothing", async (_what, token) => {
    const response = await post(token(), scanBody())

    expect(response.status).toBe(401)
    await errorOf(response)
    expect(await getDb().select().from(scan)).toHaveLength(0)
  })

  it("stores the result under the service of the token, whatever else is registered", async () => {
    const other = await seedService("another")

    await post(other.token, scanBody())

    expect(await getDb().select({ serviceId: scan.serviceId }).from(scan)).toStrictEqual([{ serviceId: other.id }])
  })

  it("stores a result of as many directories as the limit and answers 413 to one more", async () => {
    expect((await post(service.token, scanBody("/fits", ["a", "b"]))).status).toBe(200)

    const response = await post(service.token, scanBody("/too-many", ["a", "b", "c"]))

    expect(response.status).toBe(413)
    await errorOf(response)
    expect(await getDb().select({ root: scan.root }).from(scan)).toStrictEqual([{ root: "/fits" }])
  })

  it("answers 413 from the Content-Length alone, before it reads the body", async () => {
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(scanBody())
        controller.close()
      },
    })

    const response = await send("POST", "/api/v1/scans", service.token, body, { "Content-Length": "100000000" })

    expect(response.status).toBe(413)
    expect(pulled).toBeLessThanOrEqual(1)
    expect(await getDb().select().from(scan)).toHaveLength(0)
  })

  it.each([
    ["a body that is not gzip", () => new TextEncoder().encode("{}\n")],
    ["a gzip body that is cut off", () => scanBody().subarray(0, 20)],
    ["no body", () => new Uint8Array()],
  ])("answers 400 to %s with a message", async (_what, body) => {
    const response = await post(service.token, body())

    expect(response.status).toBe(400)
    await errorOf(response)
  })

  it("answers 400 to a result scanned at a time that the database cannot store", async () => {
    const lines = [
      JSON.stringify({ zuke_scan: 1, zuke_version: "1.2.3", host: "host-a", root: "/data", scanned_at: "0000-01-01T00:00:00Z" }),
      JSON.stringify({ path: ".", files: 1, size: 10, changed: { "1d": 1, "7d": 2, "30d": 3 } }),
    ]

    const response = await post(service.token, gzipSync(lines.join("\n") + "\n"))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatch(/^line 1 of the scan result: scanned_at: /)
  })

  it("answers 503 with Retry-After to a result that arrives while it stores as many as it stores at once", async () => {
    // Two bodies that do not end until they are told to: two results that are being stored.
    const open: ReadableStreamDefaultController<Uint8Array>[] = []
    const held = [0, 1].map(() => post(service.token, undefined, {}, new ReadableStream<Uint8Array>({
      start(controller) {
        open.push(controller)
      },
    })))
    await vi.waitFor(() => {
      expect(open).toHaveLength(2)
    })
    // The requests are past the token and are reading their bodies.
    await new Promise((resolve) => setTimeout(resolve, 100))

    const refused = await post(service.token, scanBody("/third"))

    expect(refused.status).toBe(503)
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0)
    expect(Number(refused.headers.get("Retry-After"))).toBeLessThanOrEqual(60)
    await errorOf(refused)

    // The two end, and the Zuke server stores a result again.
    open[0]?.enqueue(scanBody("/first"))
    open[1]?.enqueue(scanBody("/second"))
    for (const controller of open) controller.close()
    expect((await Promise.all(held)).map((response) => response.status)).toStrictEqual([200, 200])
    expect((await post(service.token, scanBody("/third"))).status).toBe(200)
    expect((await getDb().select({ root: scan.root }).from(scan).orderBy(scan.root)).map((row) => row.root)).toStrictEqual(["/first", "/second", "/third"])
  })

  it("stores a result again after one that it refused, so a refusal does not use up a place", async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await post(service.token, new TextEncoder().encode("not gzip"))).status).toBe(400)
    }

    expect((await post(service.token, scanBody())).status).toBe(200)
  })

  it.each(["PUT", "PATCH", "DELETE"])("answers 405 to %s", async (method) => {
    const response = await send(method, "/api/v1/scans", service.token, scanBody())

    expect(response.status).toBe(405)
    expect(response.headers.get("Allow")).toBe("POST")
  })

  it.each(["GET", "HEAD"])("answers 405 to %s", async (method) => {
    const response = await send(method, "/api/v1/scans", service.token)

    expect(response.status).toBe(405)
    expect(response.headers.get("Allow")).toBe("POST")
  })
})

describe("a request with the token of a service that ended", () => {
  beforeEach(async () => {
    await getDb().update(serviceRow).set({ endedAt: new Date("2026-12-01T00:00:00Z") }).where(eq(serviceRow.id, service.id))
  })

  it("stores a run", async () => {
    const response = await send("PUT", `/api/v1/runs/${RUN}`, service.token, JSON.stringify(start(service.id)), { "Content-Type": "application/json" })

    expect(response.status).toBe(204)
    expect(await getDb().select({ id: run.id }).from(run)).toStrictEqual([{ id: RUN }])
    expect(await getDb().select({ host: hostConfig.host }).from(hostConfig)).toStrictEqual([{ host: "host-a" }])
  })

  it("stores a scan result", async () => {
    const response = await send("POST", "/api/v1/scans", service.token, scanBody(), { "Content-Type": "application/x-ndjson", "Content-Encoding": "gzip" })

    expect(response.status).toBe(200)
    expect(await getDb().select({ serviceId: scan.serviceId }).from(scan)).toStrictEqual([{ serviceId: service.id }])
  })
})
