import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { applyGrantsFromEnv, type Connection, grantStatements, parseConnection, quoteIdentifier, quoteLiteral } from "./grants.server"

describe("parseConnection", () => {
  it("reads the user, the password and the database out of a plain connection URL", () => {
    expect(parseConnection("postgres://zuke_app:secret@db:5432/zuke")).toStrictEqual({ user: "zuke_app", password: "secret", database: "zuke" })
  })

  it("accepts the postgresql:// spelling, which libpq treats the same", () => {
    expect(parseConnection("postgresql://user:secret@db:5432/zuke").database).toBe("zuke")
  })

  it("reads back any user, password and database that were percent-encoded into a URL", () => {
    const part = fc.string({ unit: "binary", minLength: 1, maxLength: 12 })
    fc.assert(fc.property(part, part, part, (user, password, database) => {
      const url = `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@db:5432/${encodeURIComponent(database)}`
      expect(parseConnection(url)).toStrictEqual({ user, password, database })
    }))
  })

  it.each([".", "..", "a/b", "a b", "a?b", "a#b"])("reads the database %j, which the web would fold away or cut", (database) => {
    expect(parseConnection(`postgres://user:secret@db:5432/${encodeURIComponent(database)}`).database).toBe(database)
  })

  it("leaves a query after the database out of its name", () => {
    expect(parseConnection("postgres://user:secret@db:5432/zuke?sslmode=require").database).toBe("zuke")
  })

  it("reads no database from a URL that names none", () => {
    expect(parseConnection("postgres://user:secret@db:5432").database).toBe("")
  })
})

describe("quoteIdentifier and quoteLiteral", () => {
  it("wrap the value and double the quote of their own kind", () => {
    expect(quoteIdentifier("zuke_app")).toBe("\"zuke_app\"")
    expect(quoteIdentifier("weird\"role")).toBe("\"weird\"\"role\"")
    expect(quoteLiteral("secret")).toBe("'secret'")
    expect(quoteLiteral("o'brien")).toBe("'o''brien'")
  })

  it("do not treat a backslash specially, because standard_conforming_strings is on", () => {
    expect(quoteLiteral("back\\slash")).toBe("'back\\slash'")
  })

  it("refuse a NUL character, which would end the value early", () => {
    expect(() => quoteIdentifier("a\0b")).toThrow()
    expect(() => quoteLiteral("a\0b")).toThrow()
  })

  it("never let any text end the quoted value before its end", () => {
    fc.assert(fc.property(fc.string({ unit: "binary" }).filter((value) => !value.includes("\0")), (value) => {
      const identifier = quoteIdentifier(value)
      const literal = quoteLiteral(value)
      // Without the doubled quotes, no quote is left inside.
      expect(identifier.slice(1, -1).replaceAll("\"\"", "")).not.toContain("\"")
      expect(literal.slice(1, -1).replaceAll("''", "")).not.toContain("'")
      expect(identifier.slice(1, -1).replaceAll("\"\"", "\"")).toBe(value)
      expect(literal.slice(1, -1).replaceAll("''", "'")).toBe(value)
    }))
  })
})

const APP: Connection = { user: "zuke_app", password: "secret", database: "zuke" }
const OWNER: Connection = { user: "zuke", password: "secret", database: "zuke" }

describe("grantStatements", () => {
  it("narrows the record of the operations after the grant on every table, so that the narrowing has something to remove", () => {
    const statements = grantStatements(APP, OWNER)
    const broad = statements.findIndex((one) => one.includes("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES"))
    const narrowed = statements.findIndex((one) => one.includes("REVOKE UPDATE, DELETE, TRUNCATE ON event"))

    expect(broad).toBeGreaterThanOrEqual(0)
    expect(narrowed).toBeGreaterThan(broad)
  })

  it("narrows no other table, and grants nothing as ALL", () => {
    const statements = grantStatements(APP, OWNER)

    expect(statements.filter((one) => one.startsWith("REVOKE"))).toHaveLength(1)
    expect(statements.join("\n")).not.toMatch(/GRANT ALL|TRUNCATE ON ALL/)
  })

  it("quotes a role name with a quote in it everywhere that the role is named", () => {
    const app: Connection = { ...APP, user: "weird\"role" }
    const statements = grantStatements(app, OWNER)

    expect(statements.filter((one) => one.includes(quoteIdentifier(app.user))).length).toBeGreaterThan(1)
    for (const statement of statements) expect(statement).not.toContain(`ROLE ${app.user} `)
  })

  it("refuses to give the owner of the schema the privileges of the Zuke server, and a role with no name", () => {
    expect(() => grantStatements({ ...APP, user: OWNER.user }, OWNER)).toThrow()
    expect(() => grantStatements({ ...APP, user: "" }, OWNER)).toThrow()
  })
})

describe("applyGrantsFromEnv", () => {
  it.each([
    ["the connection of the Zuke server", { ZUKE_OWNER_DATABASE_URL: "postgres://zuke:x@db/zuke" }, "ZUKE_DATABASE_URL is required"],
    ["the connection of the owner", { ZUKE_DATABASE_URL: "postgres://zuke_app:x@db/zuke" }, "ZUKE_OWNER_DATABASE_URL is required"],
  ])("refuses to run without %s, before it reaches the database", async (_what, env, message) => {
    const unreachable = {} as Parameters<typeof applyGrantsFromEnv>[0]

    await expect(applyGrantsFromEnv(unreachable, env)).rejects.toThrow(message)
  })
})
