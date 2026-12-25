import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import { Pool } from "pg"

import { loadDatabaseUrl, loadOwnerDatabaseUrl } from "~/config.server"

import * as schema from "./schema"

/**
 * The dev server evaluates modules again on every change, so a pool in the
 * scope of the module would leak one pool per reload. The pool lives on
 * `globalThis`; the Drizzle wrapper around it is cheap and may be built again.
 */
const globalForDb = globalThis as typeof globalThis & {
  zukePool?: Pool
  zukeOwnerPool?: Pool
}

/**
 * The limits of the connections: how many there are, how long a statement
 * waits for a connection to come free, how long one statement may run, how long
 * it waits for a lock, and how long a transaction may stay open with no
 * statement running.
 *
 * They are several times what the slowest operation takes, which is storing a
 * scan result of the largest size. What they end is an operation that has
 * stopped: a transaction left open keeps its locks, and every later request
 * that needs them would wait until the process is restarted.
 */
export const POOL = { connections: 10, waitMs: 30_000, statementMs: 120_000, lockMs: 120_000, idleInTransactionMs: 120_000 } as const

export function getPool(): Pool {
  if (globalForDb.zukePool === undefined) {
    const pool = new Pool({
      connectionString: loadDatabaseUrl(process.env),
      max: POOL.connections,
      connectionTimeoutMillis: POOL.waitMs,
      statement_timeout: POOL.statementMs,
      lock_timeout: POOL.lockMs,
      idle_in_transaction_session_timeout: POOL.idleInTransactionMs,
      allowExitOnIdle: true,
    })
    // A pool emits the error of a connection that breaks while idle again, and
    // an `error` event with no listener ends the process. The pool drops the
    // broken connection, so the next statement opens a new one.
    pool.on("error", (error) => {
      console.error("the database pool lost an idle connection", error)
    })
    // The listener above covers a connection only while the pool holds it. A
    // connection that breaks while a request uses it (the database restarts,
    // or ends a transaction that stayed open too long) emits the error on
    // itself, and that too would end the process. With a listener, the
    // statement of the request fails, and the pool drops the connection when
    // the request gives it back.
    pool.on("connect", (client) => {
      client.on("error", (error) => {
        console.error("a database connection broke while a request used it", error)
      })
    })
    globalForDb.zukePool = pool
  }
  return globalForDb.zukePool
}

export type Db = NodePgDatabase<typeof schema>

export type Transaction = Parameters<Parameters<Db["transaction"]>[0]>[0]

/** Anything a statement can run on: the database, or a transaction of it. */
export type Executor = Db | Transaction

let db: Db | undefined
let ownerDb: Db | undefined

/**
 * `casing` has to match what `drizzle.config.ts` passes to drizzle-kit, or the
 * queries this builds would address columns the migrated schema does not have.
 */
export function getDb(): Db {
  db ??= drizzle(getPool(), { schema, casing: "snake_case" })
  return db
}

/**
 * The connection of the role that owns the schema.
 *
 * It exists because the role that serves requests cannot change the record of
 * the operations or empty a table: applying the grants and emptying the
 * database between tests need the owner. **Nothing that serves a request may
 * use it.**
 */
export function getOwnerDb(): Db {
  if (globalForDb.zukeOwnerPool === undefined) {
    const pool = new Pool({ connectionString: loadOwnerDatabaseUrl(process.env), allowExitOnIdle: true })
    pool.on("error", (error) => {
      console.error("the database pool of the owner lost an idle connection", error)
    })
    globalForDb.zukeOwnerPool = pool
  }
  ownerDb ??= drizzle(globalForDb.zukeOwnerPool, { schema, casing: "snake_case" })
  return ownerDb
}

/** Releases the pools that were opened. Scripts and tests end this way. */
export async function closePool(): Promise<void> {
  await Promise.all([globalForDb.zukePool?.end(), globalForDb.zukeOwnerPool?.end()])
  globalForDb.zukePool = undefined
  globalForDb.zukeOwnerPool = undefined
  db = undefined
  ownerDb = undefined
}
