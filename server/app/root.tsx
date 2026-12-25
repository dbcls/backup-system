import { isRouteErrorResponse, Link, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router"

import { readActor, withinOneRequest } from "~/auth/actor.server"
import { crossSiteRefusal, heldToSameOrigin, refusedAsCrossSite } from "~/auth/csrf"

import type { Route } from "./+types/root"
import stylesheet from "./app.css?url"

export const links: Route.LinksFunction = () => [
  { rel: "stylesheet", href: stylesheet },
]

export const middleware: Route.MiddlewareFunction[] = [
  async ({ request }, next) => {
    if (heldToSameOrigin(new URL(request.url).pathname) && refusedAsCrossSite(request)) return crossSiteRefusal()
    return keptPrivate(await withinOneRequest(() => next()))
  },
]

/**
 * Every page of the Zuke server is for signed-in people, so a response is kept
 * out of every cache unless the route said otherwise.
 */
function keptPrivate(response: Response): Response {
  if (response.headers.has("Cache-Control")) return response
  // A copy, since some responses have headers that cannot be changed.
  const kept = new Response(response.body, response)
  kept.headers.set("Cache-Control", "private, no-store")
  return kept
}

export async function loader({ request }: Route.LoaderArgs) {
  const actor = await readActor(request)
  return {
    actor: actor === null ? null : { name: actor.name, accountName: actor.accountName, isAdmin: actor.isAdmin },
  }
}

export function meta() {
  return [{ title: "Zuke" }]
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  )
}

/**
 * Signing in and out leave the application for Keycloak, so both are requests
 * of the whole document rather than client navigations.
 */
export default function App({ loaderData }: Route.ComponentProps) {
  const { actor } = loaderData

  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b p-4">
        <Link className="font-bold" to="/">Zuke</Link>
        <div className="flex items-center gap-4">
          {actor === null
            ? <a className="underline" href="/auth/login">ログイン</a>
            : (
                <>
                  <span>{actor.accountName === "" ? actor.name : `${actor.name} (${actor.accountName})`}</span>
                  {actor.isAdmin && <Link className="underline" to="/admins">管理者</Link>}
                  {actor.isAdmin && <Link className="underline" to="/events">操作の記録</Link>}
                  <form method="post" action="/auth/logout">
                    <button className="rounded border px-2 py-1">ログアウト</button>
                  </form>
                </>
              )}
        </div>
      </header>
      <Outlet />
    </>
  )
}

/** The message of an error is not shown: it can name what is inside the server. */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404

  return (
    <main>
      <h1>{notFound ? "ページが見つかりません" : "エラーが発生しました"}</h1>
      <p>{notFound ? "URL を確認してください。" : "時間をおいて、もう一度お試しください。"}</p>
    </main>
  )
}
