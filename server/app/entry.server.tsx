import { PassThrough } from "node:stream"

import { createReadableStreamFromReadable } from "@react-router/node"
import { isbot } from "isbot"
import { renderToPipeableStream } from "react-dom/server"
import { type EntryContext, type HandleErrorFunction, isRouteErrorResponse, ServerRouter } from "react-router"

import { loadConfig } from "./config.server"
import { contentSecurityPolicy, newNonce } from "./csp"
import { failureOf } from "./failure.server"
import { startPriceRefresh } from "./prices/schedule.server"

export const streamTimeout = 5_000

// The entry is loaded once when the Zuke server starts, which is when the daily fetch of the prices starts too.
startPriceRefresh()

/**
 * Renders a page, with the nonce that its inline script runs by.
 *
 * **The nonce is made here, once for the response**, and is in two places:
 * the policy in the header, and the script elements that React Router and
 * React write (`ServerRouter` hands it to `Scripts` and `ScrollRestoration`,
 * and React writes it on what a streamed part arrives in). Nothing else in
 * the page has it (`csp.ts`).
 *
 * The rest is the entry of React Router itself: a crawler waits for the whole
 * page, everybody else gets the shell as soon as it is ready, and a render
 * that has not finished a second after the timeout of the stream is aborted.
 */
export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  const nonce = newNonce()
  responseHeaders.set("Content-Security-Policy", contentSecurityPolicy(nonce, loadConfig(process.env).auth.issuerUrl))
  responseHeaders.set("Content-Type", "text/html")
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: responseStatusCode, headers: responseHeaders })
  }

  return new Promise<Response>((resolve, reject) => {
    let shellRendered = false
    const userAgent = request.headers.get("user-agent")
    const ready = (userAgent !== null && isbot(userAgent)) || routerContext.isSpaMode ? "onAllReady" : "onShellReady"
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
      abort()
    }, streamTimeout + 1000)

    const { pipe, abort } = renderToPipeableStream(
      <ServerRouter context={routerContext} url={request.url} nonce={nonce} />,
      {
        nonce,
        [ready]() {
          shellRendered = true
          const body = new PassThrough({
            final(callback) {
              // The closure would otherwise be kept until the timeout.
              clearTimeout(timeoutId)
              timeoutId = undefined
              callback()
            },
          })
          pipe(body)
          resolve(new Response(createReadableStreamFromReadable(body), { headers: responseHeaders, status: responseStatusCode }))
        },
        onShellError(error: unknown) {
          reject(error instanceof Error ? error : new Error(String(error)))
        },
        onError(error: unknown) {
          responseStatusCode = 500
          // An error of the shell rejects above and is logged by the caller.
          if (shellRendered) console.error(failureOf(error))
        },
      },
    )
  })
}

/**
 * What React Router logs for an error that a request ran into: the method and
 * the path, and the error without the values of a failed statement
 * (`failureOf`). The query of the address is left out: an address that arrives
 * from signing in has the code that is exchanged for the tokens. A request
 * that the reader gave up on is not logged.
 */
export const handleError: HandleErrorFunction = (error, { request }) => {
  if (request.signal.aborted) return
  // A route error response that React Router made itself holds the error behind it.
  const inner: unknown = isRouteErrorResponse(error) && "error" in error ? error.error : undefined
  console.error(`${request.method} ${new URL(request.url).pathname}`, failureOf(inner ?? error))
}
