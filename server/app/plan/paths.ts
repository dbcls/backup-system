/**
 * The paths of the directories of a host, as a plan keeps them: absolute,
 * with one slash between two names and none at the end. Only the root
 * directory is `/`.
 *
 * A scan result names a directory by its path under the scanned directory
 * (`.` for the scanned directory itself). A plan names it by its absolute
 * path, which stays the same when the owner scans another directory above or
 * below.
 */

/** The path of the scanned directory itself in a scan result. */
export const SCANNED = "."

/** A path without doubled slashes and without a slash at its end. */
export function cleanPath(path: string): string {
  const cleaned = path.replace(/\/+/g, "/").replace(/(?<=.)\/$/, "")
  return cleaned === "" ? "/" : cleaned
}

/**
 * Whether a text is a path as a plan keeps it: absolute, clean, and with no
 * name that is `.` or `..`, which would point somewhere else than it reads.
 */
export function isPlanPath(text: string): boolean {
  // A NUL character and half of a surrogate pair are in no path that Postgres stores.
  if (text.includes("\u0000") || !text.isWellFormed()) return false
  if (!text.startsWith("/") || text !== cleanPath(text)) return false
  return text === "/" || text.slice(1).split("/").every((name) => name !== "." && name !== "..")
}

/** The absolute path of the directory that a scan result of `root` names `relative`. */
export function absolutePath(root: string, relative: string): string {
  const base = cleanPath(root)
  if (relative === SCANNED) return base
  return base === "/" ? `/${relative}` : `${base}/${relative}`
}

/** Whether the directory `above` has the directory `below` somewhere under it. A directory is not above itself. */
export function isAbove(above: string, below: string): boolean {
  if (above === below) return false
  return above === "/" ? below.startsWith("/") : below.startsWith(`${above}/`)
}

/** Whether one of the two directories is the other or has it under it. */
export function overlaps(a: string, b: string): boolean {
  return a === b || isAbove(a, b) || isAbove(b, a)
}

/** The path that a scan result of `root` gives the directory `path`, or null when the directory is not the scanned one or under it. */
export function relativePath(root: string, path: string): string | null {
  const base = cleanPath(root)
  if (path === base) return SCANNED
  if (!isAbove(base, path)) return null
  return base === "/" ? path.slice(1) : path.slice(base.length + 1)
}

/** The directory above, or null for the root directory. */
export function parentPath(path: string): string | null {
  if (path === "/") return null
  const cut = path.lastIndexOf("/")
  return cut <= 0 ? "/" : path.slice(0, cut)
}

/** The last name of a path. The root directory has none, and gets `/`. */
export function baseName(path: string): string {
  return path === "/" ? "/" : path.slice(path.lastIndexOf("/") + 1)
}

/** The path above `relative` in a scan result: null for the scanned directory, `.` for a directory directly under it. */
export function relativeParent(relative: string): string | null {
  if (relative === SCANNED) return null
  const cut = relative.lastIndexOf("/")
  return cut === -1 ? SCANNED : relative.slice(0, cut)
}

/**
 * The order of two paths by the bytes of their UTF-8, which is the order that
 * the database pages the directories in. The order of the code units of a
 * JavaScript text is another one for a character outside the basic plane.
 */
export function compareByBytes(a: string, b: string): number {
  let at = 0
  for (; at < a.length && at < b.length;) {
    const left = a.codePointAt(at) ?? 0
    const right = b.codePointAt(at) ?? 0
    if (left !== right) return left < right ? -1 : 1
    // The two characters are the same one, so they are as long as each other.
    at += left > 0xffff ? 2 : 1
  }
  return a.length - b.length
}
