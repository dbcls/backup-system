/**
 * What an administrator types to register a notification target. The form and
 * the server use the same limits, so this file has nothing that only the
 * server can load.
 */

/** The longest address of a webhook that the form takes. */
export const MAX_WEBHOOK_URL = 500

/**
 * Whether a label has the address of a webhook in it, as when the address is
 * pasted into the wrong box. The label is written into the record of the
 * operations, which cannot be removed, and the address must never be there.
 */
export function hasWebhookAddress(label: string): boolean {
  return /hooks\.slack\.com/i.test(label)
}

/**
 * The address of a Slack webhook as it is stored, or null when it is not one.
 *
 * **Only `https://hooks.slack.com/services/...`.** The Zuke server sends a
 * request to the address that is registered. Were any address taken, an
 * administrator, or whoever got hold of the session of one, could make the
 * Zuke server send requests to hosts that only it can reach.
 *
 * **One webhook has one stored form.** A `?` or a `#` with nothing after it
 * is not a part of the address to `new URL`, and would stay in the text: the
 * same webhook could then be registered twice.
 */
export function cleanSlackWebhookUrl(typed: string): string | null {
  const text = typed.trim()
  if (text === "" || text.length > MAX_WEBHOOK_URL || /[\s?#]/.test(text)) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.hostname !== "hooks.slack.com" || url.port !== "") return null
  if (url.username !== "" || url.password !== "") return null
  if (!/^\/services(?:\/[A-Za-z0-9_-]+)+$/.test(url.pathname)) return null
  return url.href
}
