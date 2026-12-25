import { requireActor } from "~/auth/actor.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { findService, firstConfig, tokenOf } from "~/services/services.server"

import type { Route } from "./+types/service-config"

/**
 * The first configuration file of a service, as a file to put on a host. The
 * file has the token, so only an owner gets it, and no cache keeps it.
 */
export async function loader({ request, params }: Route.LoaderArgs): Promise<Response> {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findService(db, actor, params.id)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  if (!found.mine) throw new Response(null, { status: 403, statusText: "Forbidden" })

  const { publicUrl } = loadConfig(process.env)
  return new Response(firstConfig(publicUrl, found, await tokenOf(db, found.id)), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"zuke.json\"",
      "Cache-Control": "private, no-store",
    },
  })
}
