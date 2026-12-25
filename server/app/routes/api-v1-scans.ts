/**
 * `POST /api/v1/scans`: `zuke scan` sends a scan result (`docs/api.md`).
 */

import { apiError, refusal, Refused, serverError } from "~/api/errors"
import { scanLimits, storeScanBody } from "~/api/scans.server"
import { serviceOfRequest } from "~/api/token.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { failureOf } from "~/failure.server"

import type { Route } from "./+types/api-v1-scans"

/** The page where the owner adjusts the policies with the scan results of the service. */
export function planUrl(publicUrl: string, serviceId: string): string {
  return `${publicUrl}/services/${serviceId}/plan`
}

function wrongMethod(): Response {
  return apiError(405, "send a scan result with POST", { Allow: "POST" })
}

/** GET and HEAD come here. Without it, React Router answers them with a 400 that is not JSON. */
export function loader(): Response {
  return wrongMethod()
}

export async function action({ request }: Route.ActionArgs): Promise<Response> {
  if (request.method !== "POST") return wrongMethod()
  try {
    return await accept(request)
  } catch (error) {
    if (error instanceof Refused) return refusal(error)
    console.error("POST /api/v1/scans", failureOf(error))
    return serverError()
  }
}

async function accept(request: Request): Promise<Response> {
  const db = getDb()
  const serviceId = await serviceOfRequest(db, request)
  if (serviceId === null) return apiError(401, "the token is not the token of a service of this Zuke server")

  const config = loadConfig(process.env)
  const limits = scanLimits(config.scanMaxDirectories)
  // A body that says it is too large is refused before any of it is read.
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > limits.bodyBytes) {
    return apiError(413, "the scan result is larger than the Zuke server accepts")
  }
  if (request.body === null) return apiError(400, "the scan result is empty")

  await storeScanBody(db, serviceId, request.body, limits)
  return Response.json({ url: planUrl(config.publicUrl, serviceId) })
}
