import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration, useLocation, useRouteLoaderData } from "react-router"

import { readActor, withinOneRequest } from "~/auth/actor.server"
import { crossSiteRefusal, heldToSameOrigin, refusedAsCrossSite } from "~/auth/csrf"
import { loadConfig } from "~/config.server"
import { contentSecurityPolicy } from "~/csp"
import { ShellLayout } from "~/shell"
import { ButtonLink, Card, Lead, Page, PageHeading } from "~/ui"

import type { Route } from "./+types/root"
import stylesheet from "./app.css?url"

export const links: Route.LinksFunction = () => [
  { rel: "stylesheet", href: stylesheet },
]

export const middleware: Route.MiddlewareFunction[] = [
  async ({ request }, next) => {
    if (heldToSameOrigin(new URL(request.url).pathname) && refusedAsCrossSite(request)) return crossSiteRefusal()
    return guarded(await withinOneRequest(() => next()))
  },
]

/**
 * The headers that every response of the Zuke server has, unless the route
 * set them itself.
 *
 * **Kept out of every cache**: every page is for signed-in people, and some
 * show a token.
 *
 * **A Content-Security-Policy on every response.** A screen has the policy
 * with its own nonce already (`entry.server.tsx`). Everything else (JSON, a
 * redirect, a file) gets the policy with no nonce: it has no inline script.
 */
function guarded(response: Response): Response {
  if (response.headers.has("Cache-Control") && response.headers.has("Content-Security-Policy")) return response
  // A copy, since some responses have headers that cannot be changed.
  const kept = new Response(response.body, response)
  if (!kept.headers.has("Cache-Control")) kept.headers.set("Cache-Control", "private, no-store")
  if (!kept.headers.has("Content-Security-Policy")) {
    kept.headers.set("Content-Security-Policy", contentSecurityPolicy(null, loadConfig(process.env).auth.issuerUrl))
  }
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

export default function App({ loaderData }: Route.ComponentProps) {
  const { pathname } = useLocation()

  return (
    <ShellLayout account={loaderData.actor} bare={loaderData.actor === null && pathname === "/"}>
      <Outlet />
    </ShellLayout>
  )
}

/**
 * The message of an error is not shown: it can name what is inside the server.
 * The header shows who is signed in when the root loader could tell.
 */
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const notFound = isRouteErrorResponse(error) && error.status === 404
  const root = useRouteLoaderData<typeof loader>("root")

  return (
    <ShellLayout account={root?.actor}>
      <Page width="narrow">
        <Card>
          <PageHeading>{notFound ? "ページが見つかりません" : "エラーが発生しました"}</PageHeading>
          {!notFound && <div className="mt-3"><Lead>時間をおいて、もう一度お試しください。</Lead></div>}
          <div className="mt-6"><ButtonLink to="/" size="md" icon="home">Home</ButtonLink></div>
        </Card>
      </Page>
    </ShellLayout>
  )
}
