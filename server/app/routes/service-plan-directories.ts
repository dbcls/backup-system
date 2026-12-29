/**
 * The directories directly under one directory of a scan result, as the
 * screen of the policies asks for them when an owner opens the directory.
 */

import { isStorableText } from "~/api/values"
import { getDb } from "~/db/client.server"
import { SCANNED } from "~/plan/paths"
import { directoriesUnder, scansForPlan } from "~/plan/plan.server"
import { PAGE, type TreeBranch } from "~/plan/screen-data"
import { ownedService } from "~/services/access.server"

import type { Route } from "./+types/service-plan-directories"

/** The longest path of a directory in a scan result, in UTF-16 code units. */
const MAX_PATH = 4096

/** No scan result has more directories than this, so no page starts after it. */
const MAX_OFFSET = 100_000_000

export async function loader({ request, params }: Route.LoaderArgs): Promise<Response> {
  const { service } = await ownedService(request, params.id)
  const asked = new URL(request.url).searchParams
  const under = asked.get("under") ?? SCANNED
  const offset = Number(asked.get("offset") ?? "0")
  // A value that Postgres cannot take is refused here, and not found by a failed statement.
  if (under.length > MAX_PATH || !isStorableText(under) || !Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new Response(null, { status: 400, statusText: "Bad Request" })
  }

  const db = getDb()
  // The scan result has to be one of this service: an id alone would open the directories of any service.
  const scan = (await scansForPlan(db, service.id)).find((one) => one.id === asked.get("scan"))
  if (scan === undefined) throw new Response(null, { status: 404, statusText: "Not Found" })

  const page = await directoriesUnder(db, scan, under, { offset, limit: PAGE })
  const branch: TreeBranch = { ...page, next: offset + PAGE }
  return Response.json(branch)
}
