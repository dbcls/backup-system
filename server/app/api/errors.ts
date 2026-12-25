/**
 * The response of the API when it does not accept a request. `zuke` writes
 * `error` to its stderr, so the message says what the person on the host can
 * act on, and nothing about the inside of the Zuke server.
 */
export function apiError(status: number, message: string, headers?: HeadersInit): Response {
  return Response.json({ error: message }, { status, headers })
}

/** A request that the API refuses, with the status and the message of the response. */
export class Refused extends Error {
  readonly status: number
  /** When the refusal is for now only: the seconds after which `zuke` tries again. */
  readonly retryAfter: number | undefined

  constructor(status: number, message: string, retryAfter?: number) {
    super(message)
    this.name = "Refused"
    this.status = status
    this.retryAfter = retryAfter
  }
}

/** The response of a refusal. */
export function refusal(refused: Refused): Response {
  return apiError(refused.status, refused.message, refused.retryAfter === undefined ? undefined : { "Retry-After": String(refused.retryAfter) })
}

/** The response when storing failed for a reason that is not in the request. `zuke` sends the request again. */
export function serverError(): Response {
  return apiError(500, "the Zuke server could not store the request")
}
