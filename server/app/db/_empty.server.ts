/**
 * Empties every table, for the database tests. The underscore marks a file
 * that only tests import.
 *
 * It takes the connection of the owner: the role that the Zuke server connects
 * as cannot empty a table (`grants.server.ts`).
 */

import { getTableName, isTable, sql } from "drizzle-orm"

import { getOwnerDb } from "./client.server"
import * as schema from "./schema"
import { assertTestDatabase, databaseName } from "./test-database"

export async function emptyDatabase(): Promise<void> {
  const owner = getOwnerDb()
  // Checked on every call: what follows cannot be undone.
  await assertTestDatabase(owner, databaseName(process.env.ZUKE_OWNER_DATABASE_URL ?? ""))
  const names = Object.values(schema).filter((value) => isTable(value)).map((table) => `"${getTableName(table)}"`)
  await owner.execute(sql.raw(`TRUNCATE ${names.join(", ")} RESTART IDENTITY CASCADE`))
}
