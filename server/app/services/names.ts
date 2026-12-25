/**
 * The names that a person types into a form: the name of a service and the
 * name of a DDBJ account. The forms and the server use the same limits, so
 * this file has nothing that only the server can load.
 */

/** The longest name of a service, in UTF-16 code units. */
export const MAX_LABEL = 100

/** The longest name of a DDBJ account that a form takes, in UTF-16 code units. */
export const MAX_ACCOUNT_NAME = 255

/** Keycloak keeps a username in lower case, so the names are compared that way. */
export function normalizeAccountName(name: string): string {
  return name.trim().toLowerCase()
}

/**
 * The name of a service as it is stored: without the spaces around it, or
 * null when it is empty, too long, or has a control character. The name is
 * written into the configuration files and shown in lists, so it stays on one
 * line.
 */
export function cleanLabel(typed: string): string | null {
  const label = typed.trim()
  if (label === "" || label.length > MAX_LABEL) return null
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(label) ? null : label
}

/**
 * The name of a DDBJ account as it is stored: in lower case, or null when it
 * is empty, too long, or has a space or a control character.
 */
export function cleanAccountName(typed: string): string | null {
  const name = normalizeAccountName(typed)
  if (name === "" || name.length > MAX_ACCOUNT_NAME) return null
  // eslint-disable-next-line no-control-regex
  return /[\s\u0000-\u001f\u007f]/.test(name) ? null : name
}
