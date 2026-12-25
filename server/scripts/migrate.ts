/**
 * Brings a database to the schema in `drizzle/`. This is the job that runs
 * before the Zuke server starts, in development and in a deployment.
 */

import { join } from "node:path"

import { readMigrationFiles } from "drizzle-orm/migrator"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import { Client } from "pg"

import { loadDatabaseUrl } from "~/config.server"

const MIGRATIONS_FOLDER = join(import.meta.dirname, "..", "drizzle")

/**
 * Two runs at once would both read the same last migration and apply the next
 * one twice; the migrator itself takes no lock.
 */
const LOCK_KEY = 7_311_742_002

/**
 * How long a migration waits for a lock. The Zuke server keeps serving while
 * the migrations run, and its reads of a table queue behind a statement that
 * waits for that table. A migration that cannot have its table at once fails
 * and rolls back, and is run again later.
 */
const LOCK_TIMEOUT = "5s"

/** The database may still be starting: the job is started beside it. */
const CONNECT_ATTEMPTS = 60

async function connect(url: string): Promise<Client> {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({ connectionString: url })
    try {
      await client.connect()
      await client.query("SELECT 1")
      return client
    } catch (error) {
      await client.end().catch(() => undefined)
      if (attempt >= CONNECT_ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
}

const client = await connect(loadDatabaseUrl(process.env))
try {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY])
  await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`)
  await migrate(drizzle(client, { casing: "snake_case" }), { migrationsFolder: MIGRATIONS_FOLDER })
  await client.query("RESET lock_timeout")
  const total = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER }).length
  const recorded = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")
  const applied = recorded.rows[0]?.n ?? 0
  console.log(`schema is at migration ${applied} of ${total}`)
  // The migrator applies only what is newer, by `when` in the journal, than the
  // last migration it recorded, and passes over the rest without a word.
  if (applied < total) {
    throw new Error(`${total - applied} migrations in drizzle/ were not applied; the "when" of each one in drizzle/meta/_journal.json has to be later than that of every earlier one`)
  }
} finally {
  await client.end()
}
