/**
 * Empties every table, for the database tests. The underscore marks a file
 * that only tests import.
 */

import { getTableName, isTable, sql } from "drizzle-orm"

import { getDb } from "./client.server"
import * as schema from "./schema"
import { assertTestDatabase, databaseName } from "./test-database"

export async function emptyDatabase(): Promise<void> {
  const db = getDb()
  // Checked on every call: what follows cannot be undone.
  await assertTestDatabase(db, databaseName(process.env.ZUKE_DATABASE_URL ?? ""))
  const names = Object.values(schema).filter((value) => isTable(value)).map((table) => `"${getTableName(table)}"`)
  await db.execute(sql.raw(`TRUNCATE ${names.join(", ")} RESTART IDENTITY CASCADE`))
}
