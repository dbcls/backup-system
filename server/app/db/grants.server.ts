/**
 * The privileges of the role that the Zuke server connects as.
 *
 * The record of the operations is only added to, and that is enforced here
 * and not in the application or in a trigger: whatever can UPDATE the record
 * can also change what a trigger keeps, so the guarantee can only be in the
 * privileges of the role that serves requests. The role gets SELECT and INSERT
 * on `event` and nothing else. The privileges are granted one by one and not
 * as ALL, so the role cannot empty any table either.
 *
 * These are applied at the end of every run of `scripts/migrate.ts`, which
 * creates the role, sets its password and grants on the tables. A table that a
 * later migration creates is readable and writable by the role from the start,
 * through the default privileges; a table that is to be only added to needs a
 * REVOKE of its own here, as `event` has.
 */

import { sql } from "drizzle-orm"

import { loadDatabaseUrl, loadOwnerDatabaseUrl } from "~/config.server"

import type { Executor } from "./client.server"

export interface Connection {
  user: string
  password: string
  database: string
}

/**
 * The connection URL is the definition of the role. Reading the role out of
 * it, and not out of a setting of its own, means that the role that the
 * script creates and the role that the Zuke server connects as cannot differ.
 *
 * The parts are percent-decoded, as libpq decodes them: a password with an `@`
 * in it reaches Postgres decoded, and the role would otherwise be created with
 * the encoded form.
 */
export function parseConnection(url: string): Connection {
  const parsed = new URL(url)
  return {
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(rawPathOf(url)),
  }
}

/**
 * `new URL` reads a path as the web does: a database named `.` or `..` is
 * folded away, and libpq, which takes everything after the host as the name,
 * would connect to a database that this function says has no name. The part
 * before the path cannot have a `/` that is not encoded, so the first one
 * after `//` starts the name.
 */
function rawPathOf(url: string): string {
  const authority = url.slice(url.indexOf("//") + 2)
  const slash = authority.indexOf("/")
  return slash === -1 ? "" : authority.slice(slash + 1).replace(/[?#].*$/s, "")
}

export function quoteIdentifier(value: string): string {
  if (value.includes("\0")) {
    throw new Error("an identifier cannot have a NUL character")
  }
  return `"${value.replaceAll("\"", "\"\"")}"`
}

/**
 * Postgres runs with `standard_conforming_strings` on, so a backslash inside a
 * single-quoted text is an ordinary character, and doubling the quote is all
 * of the escaping.
 */
export function quoteLiteral(value: string): string {
  if (value.includes("\0")) {
    throw new Error("a text cannot have a NUL character")
  }
  return `'${value.replaceAll("'", "''")}'`
}

export function grantStatements(app: Connection, owner: Connection): string[] {
  if (app.user === "" || app.user === owner.user) {
    throw new Error("the role that the Zuke server connects as must have a name, and must not be the role that owns the schema")
  }
  const role = quoteIdentifier(app.user)
  return [
    // There is no CREATE ROLE IF NOT EXISTS, and the password is set apart so
    // that a change in the environment reaches a role that exists.
    `DO $$
     BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${quoteLiteral(app.user)}) THEN
         CREATE ROLE ${role} LOGIN;
       END IF;
     END $$`,
    `ALTER ROLE ${role} WITH LOGIN PASSWORD ${quoteLiteral(app.password)}`,
    `GRANT CONNECT ON DATABASE ${quoteIdentifier(app.database)} TO ${role}`,
    `GRANT USAGE ON SCHEMA public TO ${role}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(owner.user)} IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
    `REVOKE UPDATE, DELETE, TRUNCATE ON event FROM ${role}`,
  ]
}

/**
 * Applies the grants for the two roles that the environment names, on the
 * connection of the owner. Running it again changes nothing. Returns the
 * connection of the role that the Zuke server connects as.
 */
export async function applyGrantsFromEnv(owner: Executor, env: Record<string, string | undefined>): Promise<Connection> {
  const app = parseConnection(loadDatabaseUrl(env))
  for (const statement of grantStatements(app, parseConnection(loadOwnerDatabaseUrl(env)))) {
    await owner.execute(sql.raw(statement))
  }
  return app
}
