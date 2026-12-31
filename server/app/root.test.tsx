import { renderToStaticMarkup } from "react-dom/server"
import { createRoutesStub } from "react-router"
import { describe, expect, it } from "vitest"

import { ErrorBoundary } from "./root"

/**
 * A route error response, matched by `isRouteErrorResponse`'s own duck-typed
 * check (`status`, `statusText`, `internal`, `data`) rather than by react-router's
 * own class for one, which the public API does not export.
 */
function routeErrorResponse(status: number): unknown {
  return { status, statusText: "", internal: false, data: null }
}

function render(error: unknown): string {
  const Stub = createRoutesStub([
    { path: "/", id: "root", Component: () => null, ErrorBoundary },
  ])
  return renderToStaticMarkup(<Stub initialEntries={["/"]} hydrationData={{ errors: { root: error } }} />)
}

describe("the root ErrorBoundary", () => {
  it("says that the page is not found for a 404", () => {
    expect(render(routeErrorResponse(404))).toContain("ページが見つかりません")
  })

  it.each([404, 500])("leads back to the front page for %s", (status) => {
    expect(render(routeErrorResponse(status))).toMatch(/<a[^>]*href="\/"[^>]*>(?:(?!<\/a>).)*Home/)
  })

  it.each([400, 403, 405, 500, 503])("shows the general message for %s", (status) => {
    expect(render(routeErrorResponse(status))).toContain("エラーが発生しました")
  })

  it("does not show the message of an exception", () => {
    const html = render(new Error("connect ECONNREFUSED"))

    expect(html).toContain("エラーが発生しました")
    expect(html).not.toContain("ECONNREFUSED")
  })
})
