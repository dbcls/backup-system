/**
 * Rows that the database tests start from. The underscore marks a file that
 * only tests import.
 */

import { newServiceToken } from "~/api/token.server"

import { getDb } from "./client.server"
import { service } from "./schema"

export interface SeededService {
  id: string
  token: string
}

export async function seedService(label = "a service"): Promise<SeededService> {
  const token = newServiceToken()
  const [created] = await getDb().insert(service).values({ label, token }).returning({ id: service.id })
  if (created === undefined) throw new Error("the service was not created")
  return { id: created.id, token }
}
