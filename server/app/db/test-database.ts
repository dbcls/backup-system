/**
 * Where the database tests connect.
 *
 * The name is derived from the development one and is not configured. A
 * setting can be pointed at the wrong database, and the tests empty every table
 * of whatever they reach. The value that must not be wrong is not offered as a
 * value at all.
 *
 * `assertTestDatabase` then checks the connection that was actually made.
 */

import { sql } from "drizzle-orm"
import { Client } from "pg"

import type { Executor } from "./client.server"

const SUFFIX = "_test"

/** The database a connection URL addresses. */
export function databaseName(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""))
  if (name === "") {
    throw new Error("the connection URL names no database")
  }
  return name
}

/** The same connection, against the test database. Idempotent. */
export function testDatabaseUrl(url: string): string {
  const name = databaseName(url)
  if (name.endsWith(SUFFIX)) return url

  const parsed = new URL(url)
  parsed.pathname = `/${encodeURIComponent(name + SUFFIX)}`
  return parsed.toString()
}

/** Set once the connections in the environment point at the test database. */
const POINTED = "ZUKE_TEST_DATABASE_POINTED"

/**
 * Points the connections `names` in `env` at the test database, once.
 *
 * A setup file runs once per test file, and the environment it rewrites may be
 * shared, so what has been rewritten is marked. A development database whose
 * name already ends with the suffix is refused: its test database would be
 * itself.
 */
export function pointAtTestDatabase(env: Record<string, string | undefined>, names: readonly string[]): void {
  if (env[POINTED] === "1") return
  for (const name of names) {
    const configured = env[name]
    if (configured === undefined || configured === "") {
      throw new Error(`${name} is required to run the database tests`)
    }
    if (databaseName(configured).endsWith(SUFFIX)) {
      throw new Error(`${name} names "${databaseName(configured)}", which ends with "${SUFFIX}"; the database tests would empty it`)
    }
    env[name] = testDatabaseUrl(configured)
  }
  env[POINTED] = "1"
}

/**
 * Refuses to go on unless the connection is to the test database.
 *
 * Both halves matter: the suffix rules out a database holding anything worth
 * keeping, and the name rules out a different one that happens to end the same
 * way.
 */
export async function assertTestDatabase(db: Executor, expected: string): Promise<void> {
  const result = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
  const actual = result.rows[0]?.name

  if (actual === undefined) {
    throw new Error("could not read the name of the connected database")
  }
  if (!actual.endsWith(SUFFIX) || actual !== expected) {
    throw new Error(
      `the database tests are connected to "${actual}" and not to "${expected}"; `
      + "they empty every table, so nothing is run",
    )
  }
}

/** What the advisory lock that a run of the database tests holds is keyed on. */
const RUN_LOCK = "zuke database tests"

/**
 * Holds the test database for one run of the database tests, and returns the
 * way to let it go.
 *
 * Within a run the files go one at a time, but two runs do not know of each
 * other: every case empties every table first, so a second run started beside
 * the first clears its rows in the middle of a case. The run holds an advisory
 * lock on a connection of its own for as long as it lasts; a run that finds it
 * held stops before running anything. The lock goes with the connection, so a
 * run that dies leaves nothing behind.
 */
export async function holdTestDatabase(url: string): Promise<() => Promise<void>> {
  const client = new Client({ connectionString: url })
  await client.connect()
  const { rows } = await client.query<{ held: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS held", [RUN_LOCK])
  if (rows[0]?.held !== true) {
    await client.end()
    throw new Error(
      `another run of the database tests is using "${databaseName(url)}"; `
      + "nothing is run until it has finished",
    )
  }
  return async () => {
    await client.end()
  }
}
