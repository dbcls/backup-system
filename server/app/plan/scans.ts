/**
 * Which scan results of a service the screen of the policies works with.
 *
 * **Of the scan results of one host that overlap, only the newest is in
 * use.** Two results overlap when the scanned directory of one is the other's
 * or under it. Both have numbers for the same directories, taken at different
 * times, and a size must be counted once. The newest one is what the owner
 * scanned last: scanning a narrower directory after a wide one, or a wider
 * one after a narrow one, leaves the later scan in use.
 *
 * Results that do not overlap are all in use, each with a tree of its own.
 */

import { cleanPath, overlaps } from "./paths"

export interface ScanPlace {
  id: string
  host: string
  /** The absolute path of the scanned directory. */
  root: string
  scannedAt: Date
}

/** The newest first. Two scans of the same moment are ordered by their ids, so the order is the same every time. */
function newestFirst(a: ScanPlace, b: ScanPlace): number {
  return b.scannedAt.getTime() - a.scannedAt.getTime() || (a.id < b.id ? 1 : -1)
}

/**
 * For every scan result that is not in use, the id of the newer result that
 * it overlaps. A result that is not a key is in use.
 */
export function setAside(scans: ScanPlace[]): Map<string, string> {
  const aside = new Map<string, string>()
  const used: ScanPlace[] = []
  for (const one of [...scans].sort(newestFirst)) {
    const newer = used.find((other) => other.host === one.host && overlaps(cleanPath(other.root), cleanPath(one.root)))
    if (newer === undefined) used.push(one)
    else aside.set(one.id, newer.id)
  }
  return aside
}
