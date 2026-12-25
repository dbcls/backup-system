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

import { loadDatabaseUrl } from "~/config.server"
import { databaseName, testDatabaseUrl } from "~/db/test-database"

const developmentUrl = loadDatabaseUrl(process.env)
const testUrl = testDatabaseUrl(developmentUrl)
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

execFileSync(join("node_modules", ".bin", "tsx"), ["scripts/migrate.ts"], {
  env: { ...process.env, ZUKE_DATABASE_URL: testUrl },
  stdio: "inherit",
})
