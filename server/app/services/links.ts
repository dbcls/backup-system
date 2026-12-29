/**
 * The links of a service: to its documents, to its repository, to the steps
 * that restore it (`docs/screens.md`, the settings).
 *
 * **Only an address that a browser opens over HTTP is a link.** The name of
 * a link is shown as a link to its address, and an address such as
 * `javascript:` would run in the screen of whoever follows it. The check is
 * made when the links are saved and again when they are shown.
 *
 * The forms and the server use the same limits, so this file has nothing
 * that only the server can load.
 */

/** A link as it is stored: a name and an address. */
export interface Link {
  name: string
  url: string
}

/** The most links that a service has. */
export const MAX_LINKS = 20

/** The longest name of a link, in UTF-16 code units. */
export const MAX_LINK_NAME = 100

/** The longest address of a link, in UTF-16 code units. */
export const MAX_LINK_URL = 2048

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

/**
 * The address as it is stored and followed, or null when it is none that a
 * browser opens over HTTP or HTTPS: one with another scheme, with no host,
 * with a space or a control character, or too long.
 */
export function httpUrl(typed: string): string | null {
  const url = typed.trim()
  if (url === "" || url.length > MAX_LINK_URL) return null
  if (/\s/.test(url) || CONTROL.test(url)) return null
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const parsed = new URL(url)
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "" ? url : null
  } catch {
    return null
  }
}

/** The name of a link as it is stored, or null when it is empty, too long, or has a control character. */
export function linkName(typed: string): string | null {
  const name = typed.trim()
  return name === "" || name.length > MAX_LINK_NAME || CONTROL.test(name) ? null : name
}

/** What is wrong with a row of the form: the row, counted from 0, and the box. */
export interface LinkProblem {
  index: number
  field: "name" | "url"
}

export type CleanLinks =
  | { ok: true, links: Link[] }
  | { ok: false, reason: "too-many" }
  | { ok: false, reason: "rows", problems: LinkProblem[] }

/**
 * The links that a form sent, as they are stored, in the order of the rows.
 * A row with nothing typed into it is left out.
 */
export function cleanLinks(rows: Link[]): CleanLinks {
  const links: Link[] = []
  const problems: LinkProblem[] = []
  rows.forEach((row, index) => {
    if (row.name.trim() === "" && row.url.trim() === "") return
    const name = linkName(row.name)
    const url = httpUrl(row.url)
    if (name === null) problems.push({ index, field: "name" })
    if (url === null) problems.push({ index, field: "url" })
    if (name !== null && url !== null) links.push({ name, url })
  })
  if (problems.length > 0) return { ok: false, reason: "rows", problems }
  if (links.length > MAX_LINKS) return { ok: false, reason: "too-many" }
  return { ok: true, links }
}

/** The stored links that can be shown as links. What is stored is checked again: a row can have been written by something else. */
export function shownLinks(stored: unknown): Link[] {
  if (!Array.isArray(stored)) return []
  return stored.flatMap((one: unknown): Link[] => {
    if (typeof one !== "object" || one === null) return []
    const { name, url } = one as { name?: unknown, url?: unknown }
    if (typeof name !== "string" || typeof url !== "string") return []
    const cleanName = linkName(name)
    const cleanUrl = httpUrl(url)
    return cleanName === null || cleanUrl === null ? [] : [{ name: cleanName, url: cleanUrl }]
  })
}
