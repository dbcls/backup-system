/**
 * Points the database tests at the test database.
 *
 * The rewrite happens here and not in `config.server.ts` because the Zuke
 * server has no test database: it reads the connection URLs that the
 * environment gives it, and this replaces them before anything asks for the
 * configuration. The pools are built on first use, which is after the setup
 * file has run.
 */

import { afterAll, beforeAll } from "vitest"

import { closePool, getDb, getOwnerDb } from "~/db/client.server"
import { assertTestDatabase, databaseName, pointAtTestDatabase } from "~/db/test-database"

pointAtTestDatabase(process.env, ["ZUKE_DATABASE_URL", "ZUKE_OWNER_DATABASE_URL"])

beforeAll(async () => {
  // Both connections: the one of the owner empties the tables, and the one of
  // the Zuke server is what the code under test writes through.
  await assertTestDatabase(getOwnerDb(), databaseName(process.env.ZUKE_OWNER_DATABASE_URL ?? ""))
  await assertTestDatabase(getDb(), databaseName(process.env.ZUKE_DATABASE_URL ?? ""))
})

afterAll(async () => {
  await closePool()
})
