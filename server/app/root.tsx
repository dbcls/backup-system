import { isRouteErrorResponse, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router"

import type { Route } from "./+types/root"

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

export default function App() {
  return <Outlet />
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
