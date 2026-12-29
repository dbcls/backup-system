import { requireActor } from "~/auth/actor.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { hostConfigText } from "~/plan/setup.server"
import { findService, firstConfig, tokenOf } from "~/services/services.server"

import type { Route } from "./+types/service-config"

/**
 * A configuration file of a service, as a file to put on a host: the first
 * one, or with `?host=` the one that the plan gives that host. The file has
 * the token, so only an owner gets it, and no cache keeps it.
 */
export async function loader({ request, params }: Route.LoaderArgs): Promise<Response> {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findService(db, actor, params.id)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  if (!found.mine) throw new Response(null, { status: 403, statusText: "Forbidden" })

  const { publicUrl } = loadConfig(process.env)
  const token = await tokenOf(db, found.id)
  const host = new URL(request.url).searchParams.get("host")
  const text = host === null ? firstConfig(publicUrl, found, token) : await hostConfigText(db, found, { url: publicUrl, token }, host)
  // The plan copies no directory of a host of that name.
  if (text === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  return new Response(text, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"zuke.json\"",
      "Cache-Control": "private, no-store",
    },
  })
}
