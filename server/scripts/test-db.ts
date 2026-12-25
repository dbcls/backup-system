/**
 * Creates the database that the tests run against and brings it to the schema
 * in `drizzle/`.
 *
 * Chained onto the development migrate so that the two cannot drift: a
 * migration that reached only one of them would show up as tests failing
 * against a table the Zuke server no longer has.
 */

import { execFileSync } from "node:child_process"
import { join } from "node:path"

import { Client } from "pg"

import { loadDatabaseUrl, loadOwnerDatabaseUrl } from "~/config.server"
import { databaseName, testDatabaseUrl } from "~/db/test-database"

const developmentUrl = loadOwnerDatabaseUrl(process.env)
const testUrl = testDatabaseUrl(developmentUrl)
const appTestUrl = testDatabaseUrl(loadDatabaseUrl(process.env))
const name = databaseName(testUrl)

// CREATE DATABASE cannot run on the database it makes, so the connection for
// it is the development one.
const admin = new Client({ connectionString: developmentUrl })
await admin.connect()
try {
  const present = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])
  if (present.rowCount === 0) {
    await admin.query(`CREATE DATABASE "${name.replaceAll("\"", "\"\"")}"`)
    console.log(`created ${name}`)
  }
} finally {
  await admin.end()
}

// The schema and the grants come from the job that a deployment runs; only the
// two connections differ.
execFileSync(join("node_modules", ".bin", "tsx"), ["scripts/migrate.ts"], {
  env: { ...process.env, ZUKE_DATABASE_URL: appTestUrl, ZUKE_OWNER_DATABASE_URL: testUrl },
  stdio: "inherit",
})
