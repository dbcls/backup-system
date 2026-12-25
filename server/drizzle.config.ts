import { defineConfig } from "drizzle-kit"

import { loadOwnerDatabaseUrl } from "./app/config.server"

/**
 * `casing: "snake_case"` lets the table definitions leave column names out:
 * identifiers are camelCase in TypeScript and snake_case in Postgres. The same
 * option is passed to the runtime client, and the two have to agree.
 *
 * `out` is where `drizzle-kit generate` writes the migrations, and they are the
 * only way the schema reaches a database, development included
 * (`scripts/migrate.ts`). `drizzle-kit push` is not used.
 *
 * The URL is the one of the owner, the only role that may change the schema.
 */
export default defineConfig({
  schema: "./app/db/schema/index.ts",
  dialect: "postgresql",
  casing: "snake_case",
  out: "./drizzle",
  dbCredentials: { url: loadOwnerDatabaseUrl(process.env) },
})
