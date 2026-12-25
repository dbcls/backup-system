/**
 * Running two operations in a fixed order, for the database tests of row locks.
 * The underscore marks a file that only tests import.
 *
 * A connection of the test holds a row in a transaction of its own
 * (`holdRows`). The test starts each operation without awaiting it, and before
 * it starts the next one, it waits until the operation is queued on a lock
 * (`waitingOnLocks`). When the test releases the row, the operations run in the
 * order they were queued in, because Postgres grants a row lock to its waiters
 * in that order. A sleep would not fix the order.
 */

import { sql } from "drizzle-orm"
import { onTestFinished } from "vitest"

import { getDb, getPool } from "~/db/client.server"

/** How long `waitingOnLocks` waits for the count. */
const WAITING_LIMIT_MS = 2_000
const POLL_MS = 20

export interface HeldRows {
  /** Runs a statement in the holding transaction. */
  query: (text: string, params?: unknown[]) => Promise<void>
  /** Commits the holding transaction. */
  release: () => Promise<void>
}

/** Runs `statement` in a transaction of its own. It has to lock a row, or nothing would wait on it. */
export async function holdRows(statement: string, params: unknown[] = []): Promise<HeldRows> {
  const client = await getPool().connect()
  let open = true
  const end = async (finish: "COMMIT" | "ROLLBACK"): Promise<void> => {
    if (!open) return
    open = false
    try {
      await client.query(finish)
      client.release()
    } catch (error) {
      client.release(true)
      throw error
    }
  }
  onTestFinished(() => end("ROLLBACK"))

  await client.query("BEGIN")
  const locked = await client.query(statement, params)
  if ((locked.rowCount ?? 0) === 0) {
    throw new Error(`the statement locked no row, so no operation would wait on it: ${statement}`)
  }
  return {
    query: async (text, values = []) => {
      await client.query(text, values)
    },
    release: () => end("COMMIT"),
  }
}

/** Resolves when exactly `count` connections to the test database wait on a lock. */
export async function waitingOnLocks(count: number): Promise<void> {
  const deadline = Date.now() + WAITING_LIMIT_MS
  for (;;) {
    const waiters = await getDb().execute(sql`
      SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)
    if (waiters.rows.length === count) return
    if (Date.now() >= deadline) {
      throw new Error(`expected ${count} connection(s) waiting on a lock, found ${waiters.rows.length}`)
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
