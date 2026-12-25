/**
 * Whether the Zuke server can do its work: 503 when it cannot reach the
 * database. A monitor outside the Zuke server reads this, because the Zuke
 * server cannot report that it stopped.
 */

import { sql } from "drizzle-orm"

import { getDb } from "~/db/client.server"

export async function loader(): Promise<Response> {
  let database = true
  try {
    await getDb().execute(sql`select 1`)
  } catch (error) {
    // The message can name what is inside the server, so it goes to the log
    // and not into the response.
    console.error("health check failed: database", error)
    database = false
  }
  return Response.json({ ok: database, checks: [{ name: "database", ok: database }] }, { status: database ? 200 : 503 })
}
