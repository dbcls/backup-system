/**
 * `PUT /api/v1/runs/<id>`: `zuke run` sends the start, the result, or the skip
 * of one run (`docs/api.md`).
 */

import { apiError, serverError } from "~/api/errors"
import { parseRunReport } from "~/api/run-report"
import { storeRun } from "~/api/runs.server"
import { serviceOfRequest } from "~/api/token.server"
import { getDb } from "~/db/client.server"
import { failureOf } from "~/failure.server"

import type { Route } from "./+types/api-v1-runs"

/** The record of a run with a configuration file of many policies has a few KiB. */
const MAX_BODY_BYTES = 1024 * 1024

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The JSON of the body, or null when the body is too large, is not UTF-8, or is not JSON. */
async function readJson(request: Request): Promise<{ value: unknown } | null> {
  if (request.body === null) return null
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of request.body) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) return null
    chunks.push(chunk)
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
    return { value: JSON.parse(text) as unknown }
  } catch {
    return null
  }
}

function wrongMethod(): Response {
  return apiError(405, "send the record of a run with PUT", { Allow: "PUT" })
}

/** GET and HEAD come here. Without it, React Router answers them with a 400 that is not JSON. */
export function loader(): Response {
  return wrongMethod()
}

export async function action({ request, params }: Route.ActionArgs): Promise<Response> {
  if (request.method !== "PUT") return wrongMethod()
  try {
    return await accept(request, params.id)
  } catch (error) {
    console.error("PUT /api/v1/runs", failureOf(error))
    return serverError()
  }
}

async function accept(request: Request, idInAddress: string): Promise<Response> {
  const db = getDb()
  const serviceId = await serviceOfRequest(db, request)
  if (serviceId === null) return apiError(401, "the token is not the token of a service of this Zuke server")

  const id = idInAddress.toLowerCase()
  if (!UUID.test(id)) return apiError(400, "the id of the run in the address is not a UUID")

  const body = await readJson(request)
  if (body === null) return apiError(400, "the body is not JSON of 1 MiB or less")
  const parsed = parseRunReport(body.value)
  if (!parsed.ok) return apiError(400, parsed.message)

  // A token pasted into the configuration file of another service is found
  // here, and not by results that show up under the wrong service.
  if (parsed.report.config.service.id.toLowerCase() !== serviceId) {
    return apiError(403, "the token is the token of another service than the service.id of the configuration file")
  }

  await storeRun(db, serviceId, id, parsed.report)
  return new Response(null, { status: 204 })
}
