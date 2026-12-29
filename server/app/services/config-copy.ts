/**
 * The copy of a configuration file as text, with its fields in the order of
 * the file.
 *
 * Postgres keeps a JSON object with its keys sorted, so the copy comes back
 * with `policies` before `service`. An owner reads the copy beside the file
 * on the host, and writes a new file from it after losing a host, so the
 * fields are put back in the order that `docs/config.md` lists them. The
 * environment variables of a command are put in the order of their names.
 */

type Order = readonly string[]

const TOP: Order = ["service", "server", "before", "policies"]
const SERVICE: Order = ["id", "label"]
const SERVER: Order = ["url", "token"]
const COMMAND: Order = ["command", "cwd", "env", "timeout"]
const POLICY: Order = ["name", "every", "keep_snapshots", "max_removed", "lock_file", "before", "sources", "destination"]
const SOURCE: Order = ["name", "path", "exclude"]
const DESTINATION: Order = ["name", "type", "endpoint", "bucket", "prefix", "region", "storage_class", "credentials_file", "host", "path"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The object with the fields of `order` first, and every other field after
 * them as it was. `inner` puts the values of some fields in order too.
 */
function ordered(value: unknown, order: Order, inner: Record<string, (value: unknown) => unknown> = {}): unknown {
  if (!isRecord(value)) return value
  const keys = [...order.filter((key) => Object.hasOwn(value, key)), ...Object.keys(value).filter((key) => !order.includes(key))]
  // A copy is whatever a host sent, and can have a field named as something that every object inherits.
  const put = (key: string): unknown => Object.hasOwn(inner, key) ? inner[key]?.(value[key]) : value[key]
  return Object.fromEntries(keys.map((key) => [key, put(key)]))
}

function each(value: unknown, one: (value: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(one) : value
}

/**
 * The variables of a command by their names. They are the one object of a
 * configuration file whose fields an owner names, so no list says their
 * order: Postgres gives them back by the length of their names, and the file
 * that the Zuke server puts out has them as they were typed. A copy and a
 * file are compared as text, and the same variables must read the same.
 */
function byName(value: unknown): unknown {
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.keys(value).sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map((name) => [name, value[name]]))
}

const commands = (value: unknown) => each(value, (one) => ordered(one, COMMAND, { env: byName }))

/** The copy in the order of a configuration file. A copy of another shape is returned with its values as they are. */
export function inFileOrder(config: unknown): unknown {
  return ordered(config, TOP, {
    service: (value) => ordered(value, SERVICE),
    server: (value) => ordered(value, SERVER),
    before: commands,
    policies: (value) => each(value, (policy) => ordered(policy, POLICY, {
      before: commands,
      sources: (sources) => each(sources, (source) => ordered(source, SOURCE)),
      destination: (destination) => ordered(destination, DESTINATION),
    })),
  })
}

/**
 * A copy that has more characters than this, as Postgres writes it, is
 * neither read nor drawn nor compared: a host can send a configuration file
 * of any size, and every screen of a service reads the copies of its hosts.
 */
export const COPY_SHOWN_CHARS = 64 * 1024

/** The copy as the text of a configuration file. */
export function configCopyText(config: unknown): string {
  return `${JSON.stringify(inFileOrder(config), null, 2)}\n`
}
