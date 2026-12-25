import { sql } from "drizzle-orm"
import { describe, expect, it, vi } from "vitest"

import { getDb } from "./client.server"

describe("a connection that the database ends while a request uses it", () => {
  it("fails the statements of that request and leaves the process and the pool working", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const db = getDb()

    const failed = await db.transaction(async (tx) => {
      const [backend] = (await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows
      // Another connection ends this one, as a restart of the database does.
      await db.execute(sql`select pg_terminate_backend(${backend?.pid ?? 0})`)
      await tx.execute(sql`select 1`)
      return "the statement after the end of the connection succeeded"
    }).then((value) => value, (error: unknown) => error)

    expect(failed).toBeInstanceOf(Error)
    // The process is still here to run this, and the pool gives a connection that works.
    expect((await db.execute<{ one: number }>(sql`select 1 as one`)).rows).toStrictEqual([{ one: 1 }])
    logged.mockRestore()
  })
})
