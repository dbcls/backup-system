import { Readable } from "node:stream"

import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { Refused } from "./errors"
import { linesOf } from "./lines"

const ROOMY = { lineBytes: 1 << 20, totalBytes: 1 << 30 }

/** The bytes as the chunks that a stream brings, cut at `cuts`. */
function chunksOf(bytes: Uint8Array, cuts: number[]): AsyncIterable<Uint8Array> {
  const chunks: Uint8Array[] = []
  let start = 0
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    const end = Math.min(Math.max(cut, start), bytes.length)
    chunks.push(bytes.subarray(start, end))
    start = end
  }
  chunks.push(bytes.subarray(start))
  return Readable.from(chunks, { objectMode: true }) as AsyncIterable<Uint8Array>
}

async function collect(bytes: Uint8Array, cuts: number[] = [], limits = ROOMY): Promise<string[]> {
  const lines: string[] = []
  for await (const line of linesOf(chunksOf(bytes, cuts), limits)) lines.push(line)
  return lines
}

async function refusal(bytes: Uint8Array, cuts: number[] = [], limits = ROOMY): Promise<{ status: number, message: string }> {
  try {
    await collect(bytes, cuts, limits)
  } catch (error) {
    if (error instanceof Refused) return { status: error.status, message: error.message }
    throw error
  }
  throw new Error("the lines were read without a refusal")
}

const encode = (text: string) => new TextEncoder().encode(text)

/** A line of a scan result: not empty, and no newline in it. */
const line = fc.string({ unit: "binary", minLength: 1, maxLength: 40 }).filter((text) => !text.includes("\n"))

describe("linesOf", () => {
  it("returns the lines whatever the chunks are, with or without a newline at the end", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(line, { maxLength: 12 }),
      fc.boolean(),
      fc.array(fc.nat(600), { maxLength: 8 }),
      async (lines, newlineAtEnd, cuts) => {
        const text = lines.join("\n") + (newlineAtEnd && lines.length > 0 ? "\n" : "")
        expect(await collect(encode(text), cuts)).toStrictEqual(lines)
      },
    ))
  })

  it("puts a character back together when a chunk ends inside it", async () => {
    const bytes = encode("データ/上\n.\n")
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(await collect(bytes, [cut])).toStrictEqual(["データ/上", "."])
    }
  })

  it("keeps a byte order mark at the start of a line as a character", async () => {
    expect(await collect(encode("\uFEFFa\n\uFEFFb\n"))).toStrictEqual(["\uFEFFa", "\uFEFFb"])
  })

  it("returns nothing for no bytes", async () => {
    expect(await collect(new Uint8Array())).toStrictEqual([])
  })

  it.each([
    ["between two lines", "a\n\nb\n"],
    ["at the start", "\na\n"],
    ["at the end", "a\n\n"],
  ])("refuses an empty line %s", async (_where, text) => {
    expect(await refusal(encode(text))).toStrictEqual({ status: 400, message: "the scan result has an empty line" })
  })

  it("refuses bytes that are not UTF-8", async () => {
    expect((await refusal(Uint8Array.of(0x61, 0xff, 0x0a))).status).toBe(400)
  })

  it("refuses a character that the stream cuts off at its end", async () => {
    const whole = encode("上")
    expect((await refusal(whole.subarray(0, whole.length - 1))).status).toBe(400)
  })

  it("accepts a line of exactly the limit and refuses one byte more", async () => {
    const limits = { lineBytes: 8, totalBytes: 1 << 20 }
    expect(await collect(encode("12345678\nab\n"), [], limits)).toStrictEqual(["12345678", "ab"])
    expect(await refusal(encode("123456789\n"), [], limits)).toStrictEqual({ status: 400, message: "the scan result has a line that is too long" })
  })

  it("refuses a long line before its newline arrives, however the chunks are cut", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.nat(40), { maxLength: 6 }), async (cuts) => {
      const limits = { lineBytes: 8, totalBytes: 1 << 20 }
      expect((await refusal(encode("ok\n" + "x".repeat(30)), cuts, limits)).status).toBe(400)
    }))
  })

  it("accepts a stream of exactly the limit and refuses one byte more with 413", async () => {
    const limits = { lineBytes: 100, totalBytes: 6 }
    expect(await collect(encode("ab\ncd\n"), [], limits)).toStrictEqual(["ab", "cd"])
    expect((await refusal(encode("ab\ncde\n"), [], limits)).status).toBe(413)
  })
})
