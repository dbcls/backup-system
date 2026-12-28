/**
 * Fetches the AWS price lists and the dollar-yen rate now, whatever the time
 * of the fetch before, and says what happened at each source.
 */

import { closePool, getDb } from "~/db/client.server"
import { fetchJson, refreshPrices } from "~/prices/store.server"

const USAGE = `usage:
  npm run prices:fetch`

if (process.argv.length > 2) {
  console.error(USAGE)
  process.exitCode = 1
} else {
  const outcomes = await refreshPrices(getDb(), fetchJson, true)
  for (const [source, outcome] of Object.entries(outcomes)) console.log(`${source}: ${outcome}`)
  if (Object.values(outcomes).some((outcome) => outcome !== "fetched")) process.exitCode = 1
}

await closePool()
