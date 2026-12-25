/**
 * What of an error goes into the log.
 *
 * **Never the values of a statement.** The error that drizzle makes of a
 * failed statement has the statement and its values in the message, and the
 * values can be the token of a service or the ID token of a person. The error
 * of the database behind it says what failed without them.
 */
export function failureOf(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { message: "not an Error" }
  const failedStatement = "query" in error && "params" in error
  const failure: Record<string, unknown> = {
    name: error.name,
    message: failedStatement ? "a statement failed" : error.message,
  }
  if ("code" in error && typeof error.code === "string") failure.code = error.code
  if (!failedStatement && error.stack !== undefined) failure.stack = error.stack
  if (error.cause instanceof Error) failure.cause = failureOf(error.cause)
  return failure
}
