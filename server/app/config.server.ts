/**
 * The configuration is read from the environment each time `loadConfig` is
 * called. A required setting that is absent is found at the first call: the
 * database probe of `/healthz` is such a call, so `/healthz` responds with 503
 * when a setting is missing.
 *
 * Values never appear in error messages: the connection URL has a password,
 * and a failure at start is the most likely thing to end up in a log.
 */

export interface AuthConfig {
  issuerUrl: string
  clientId: string
}

export interface Config {
  databaseUrl: string
  /**
   * The address that a browser and `zuke` use, without a trailing slash. The
   * redirect URI of the login, the `server.url` of the configuration files
   * that the Zuke server writes, the URL in the response to a scan result, and
   * the `Secure` attribute of the cookies all come from this one value, so
   * they cannot disagree.
   */
  publicUrl: string
  auth: AuthConfig
  /** The number of directories of one scan result that the Zuke server accepts. */
  scanMaxDirectories: number
}

const DEFAULT_SCAN_MAX_DIRECTORIES = 1_000_000

type Env = Record<string, string | undefined>

function required(env: Env, name: string): string {
  const value = env[name]
  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} is required`)
  }
  return value.trim()
}

/** An origin (`https://host` or `https://host:port`) with nothing after it. */
function origin(env: Env, name: string): string {
  const value = required(env, name)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be a URL`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${name} must start with https:// or http://`)
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    throw new Error(`${name} must have only a scheme, a host, and a port`)
  }
  return url.origin
}

function httpUrl(env: Env, name: string): string {
  const value = required(env, name)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} must be a URL`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${name} must start with https:// or http://`)
  }
  return value
}

function positiveInteger(env: Env, name: string, fallback: number): number {
  const value = env[name]
  if (value === undefined || value.trim() === "") return fallback
  if (!/^[1-9][0-9]*$/.test(value.trim())) {
    throw new Error(`${name} must be a whole number of 1 or more`)
  }
  const parsed = Number(value.trim())
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} is too large`)
  }
  return parsed
}

/** The connection of the role that serves requests. The role cannot change the schema or the record of the operations. */
export function loadDatabaseUrl(env: Env): string {
  return required(env, "ZUKE_DATABASE_URL")
}

/**
 * The connection of the role that owns the schema. Only the migrations, the
 * grants and the tests use it: the Zuke server that serves requests is not
 * given it.
 */
export function loadOwnerDatabaseUrl(env: Env): string {
  return required(env, "ZUKE_OWNER_DATABASE_URL")
}

export function loadConfig(env: Env): Config {
  return {
    databaseUrl: loadDatabaseUrl(env),
    publicUrl: origin(env, "ZUKE_PUBLIC_URL"),
    auth: {
      issuerUrl: httpUrl(env, "ZUKE_AUTH_ISSUER_URL"),
      clientId: required(env, "ZUKE_AUTH_CLIENT_ID"),
    },
    scanMaxDirectories: positiveInteger(env, "ZUKE_SCAN_MAX_DIRECTORIES", DEFAULT_SCAN_MAX_DIRECTORIES),
  }
}

/**
 * Whether the Zuke server fetches the AWS price lists and the dollar-yen
 * rate: once a day, and when a destination is registered with a region that
 * has no stored price list. `ZUKE_PRICE_FETCH=off` turns both off, for a
 * place that must not reach the internet: the screens then show the prices
 * that are stored, or the defaults.
 */
export function priceFetchEnabled(env: Env): boolean {
  return env.ZUKE_PRICE_FETCH !== "off"
}

/** Where Keycloak returns a browser that signed in. Registered with the client at Keycloak. */
export function redirectUriOf(config: Config): string {
  return `${config.publicUrl}/auth/callback`
}

/**
 * Whether the cookies get `Secure`. It comes from the scheme of the public
 * address and is not a setting of its own, so a deployment over https cannot
 * leave it off.
 */
export function cookiesAreSecure(config: Config): boolean {
  return config.publicUrl.startsWith("https://")
}
