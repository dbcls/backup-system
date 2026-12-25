import { DrizzleQueryError } from "drizzle-orm/errors"
import { describe, expect, it } from "vitest"

import { failureOf } from "./failure.server"

describe("failureOf", () => {
  it("leaves the statement and its values out of a failed statement, and keeps what the database said", () => {
    const database = Object.assign(new Error("connection terminated"), { code: "57P01" })
    const failed = new DrizzleQueryError("select id from service where token = $1", ["the-token-of-a-service"], database)

    const logged = JSON.stringify(failureOf(failed))

    expect(logged).not.toContain("the-token-of-a-service")
    expect(logged).not.toContain("select id")
    expect(failureOf(failed)).toMatchObject({ message: "a statement failed", cause: { message: "connection terminated", code: "57P01" } })
  })

  it("leaves the values out when the failed statement is the cause of another error", () => {
    const failed = new DrizzleQueryError("insert into session values ($1)", ["the-id-token"], new Error("timeout"))

    expect(JSON.stringify(failureOf(new Error("could not sign in", { cause: failed })))).not.toContain("the-id-token")
  })

  it("keeps the message, the code and the stack of any other error", () => {
    const error = Object.assign(new Error("no such file"), { code: "ENOENT" })

    expect(failureOf(error)).toMatchObject({ name: "Error", message: "no such file", code: "ENOENT" })
    expect(failureOf(error).stack).toContain("no such file")
  })

  it.each([undefined, null, "text", 1, { message: "looks like an error" }])("answers %j, which is not an error", (thrown) => {
    expect(failureOf(thrown)).toStrictEqual({ message: "not an Error" })
  })
})
