/**
 * Points the database tests at the test database.
 *
 * The rewrite happens here and not in `config.server.ts` because the Zuke
 * server has no test database: it reads the connection URL that the environment
 * gives it, and this replaces the URL before anything asks for the
 * configuration. `getPool` builds its pool on first use, which is after the
 * setup file has run.
 */

import { afterAll, beforeAll } from "vitest"

import { closePool, getDb } from "~/db/client.server"
import { assertTestDatabase, databaseName, pointAtTestDatabase } from "~/db/test-database"

pointAtTestDatabase(process.env, "ZUKE_DATABASE_URL")

beforeAll(async () => {
  await assertTestDatabase(getDb(), databaseName(process.env.ZUKE_DATABASE_URL ?? ""))
})

afterAll(async () => {
  await closePool()
})
