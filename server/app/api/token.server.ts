/**
 * Which service a request of `zuke` is for.
 *
 * `zuke` sends the token of the service as `Authorization: Bearer <token>`.
 * The token belongs to the service and to no person, so that a change of
 * owners does not stop the scheduled runs.
 */

import { randomBytes } from "node:crypto"

import { eq } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { service } from "~/db/schema"

const TOKEN_BYTES = 32

/** A token as the Zuke server makes it: 32 bytes of base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** 32 bytes from the CSPRNG. base64url, so it needs no escaping in JSON or in a command line. */
export function newServiceToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url")
}

/** The token of an `Authorization` header, or null when the header has none in the form the Zuke server makes. */
export function bearerToken(header: string | null): string | null {
  if (header === null) return null
  const match = /^Bearer +(\S+)$/i.exec(header.trim())
  const token = match?.[1]
  return token !== undefined && TOKEN.test(token) ? token : null
}

/** The id of the service that the token of the request belongs to, or null. */
export async function serviceOfRequest(db: Executor, request: Request): Promise<string | null> {
  const token = bearerToken(request.headers.get("authorization"))
  if (token === null) return null
  const [found] = await db.select({ id: service.id }).from(service).where(eq(service.token, token))
  return found?.id ?? null
}
