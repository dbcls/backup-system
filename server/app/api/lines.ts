/**
 * Reading JSON Lines from a stream of bytes, one line at a time.
 *
 * Nothing here keeps more than one line and one chunk: a scan result has a
 * line for every directory of a service and does not fit in memory as a whole.
 */

import { Refused } from "./errors"

export interface LineLimits {
  /** The longest line, in bytes, without its newline. */
  lineBytes: number
  /** The most bytes that all the lines may have together, newlines included. */
  totalBytes: number
}

const NEWLINE = 0x0a

/**
 * The lines of `chunks`, decoded as UTF-8. A newline ends a line; the last
 * line may end without one. An empty line is refused, because no line of a
 * scan result is empty and a result that has one was not written by `zuke`.
 *
 * Refuses with 400 a line longer than `lineBytes` and bytes that are not
 * UTF-8, and with 413 a stream longer than `totalBytes`.
 */
export async function* linesOf(chunks: AsyncIterable<Uint8Array>, limits: LineLimits): AsyncGenerator<string> {
  // `ignoreBOM` keeps a byte order mark as a character: without it, the
  // decoder would drop one from the start of every line.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const decode = (bytes: Uint8Array): string => {
    if (bytes.length === 0) throw new Refused(400, "the scan result has an empty line")
    try {
      return decoder.decode(bytes)
    } catch {
      throw new Refused(400, "the scan result has a line that is not UTF-8")
    }
  }

  let total = 0
  // The part of a line that the chunks so far have brought.
  let pending: Uint8Array[] = []
  let pendingBytes = 0

  for await (const chunk of chunks) {
    total += chunk.length
    if (total > limits.totalBytes) throw new Refused(413, "the scan result is larger than the Zuke server accepts")

    let start = 0
    for (;;) {
      const end = chunk.indexOf(NEWLINE, start)
      if (end === -1) break
      const piece = chunk.subarray(start, end)
      if (pendingBytes + piece.length > limits.lineBytes) throw new Refused(400, "the scan result has a line that is too long")
      yield decode(pending.length === 0 ? piece : Buffer.concat([...pending, piece]))
      pending = []
      pendingBytes = 0
      start = end + 1
    }
    if (start < chunk.length) {
      // A copy, because the stream may use the memory of the chunk again.
      const rest = chunk.slice(start)
      pendingBytes += rest.length
      if (pendingBytes > limits.lineBytes) throw new Refused(400, "the scan result has a line that is too long")
      pending.push(rest)
    }
  }
  if (pendingBytes > 0) yield decode(Buffer.concat(pending))
}
