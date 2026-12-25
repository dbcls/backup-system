import { redirect } from "react-router"

import { beginLogin } from "~/auth/oidc.server"

import type { Route } from "./+types/auth-login"

/**
 * The start of signing in. It has no screen: the only thing it does is hand the
 * browser to Keycloak, with a short cookie that holds `state`, the PKCE
 * verifier, the nonce and where to come back to.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const asked = new URL(request.url).searchParams.get("redirect")
  const { authorizationUrl, cookie } = await beginLogin(asked)
  return redirect(authorizationUrl, { headers: { "Set-Cookie": cookie } })
}
