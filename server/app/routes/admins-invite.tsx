import { useEffect, useRef, useSyncExternalStore } from "react"
import { redirect, useSubmit } from "react-router"

import { readActor, requireActor } from "~/auth/actor.server"
import { invitationStep, type InvitationStep, KEPT_INVITATION } from "~/auth/invitation-link"
import { acceptInvitation, type InvitationOutcome } from "~/auth/invitations.server"
import { getDb } from "~/db/client.server"
import { Callout, Card, Page, PageHeading, TextLink } from "~/ui"

import type { Route } from "./+types/admins-invite"

/**
 * Where an invitation link lands (`/admins/invite#<value>`).
 *
 * The value is in the fragment and reaches the server only in a POST
 * (`auth/invitation-link.ts`). Opening the page spends nothing: the loader is
 * not given the value, and the page's script sends it once the reader is
 * signed in. A reader who is not signed in is sent to sign in by the script
 * rather than by a redirect, because the script has to keep the value first.
 * That is why this page asks for no session when it is opened.
 *
 * **Becoming an administrator goes straight on to the list of administrators**,
 * with their own row in it. Every other outcome stays here to say why nothing
 * happened, the link being left for somebody else included.
 */
export async function loader({ request }: Route.LoaderArgs) {
  return { signedIn: await readActor(request) !== null }
}

/** What the page shows. Becoming an administrator goes on to the list instead. */
type Shown = Exclude<InvitationOutcome, "granted">

export async function action({ request }: Route.ActionArgs): Promise<{ outcome: Shown }> {
  const actor = await requireActor(request)
  const token = (await request.formData()).get("token")
  const outcome = typeof token === "string" && token !== ""
    ? await acceptInvitation(getDb(), token, { sub: actor.sub, accountName: actor.accountName, name: actor.name })
    : "unknown"
  if (outcome === "granted") throw redirect("/admins")
  return { outcome }
}

const SAID: Record<Shown, string> = {
  already: "すでに管理者です。この招待リンクは使っていないので、招待する相手がそのまま使えます。",
  expired: "この招待リンクは期限が切れています。管理者に、新しいリンクを頼んでください。",
  used: "この招待リンクは使用済みです。管理者に、新しいリンクを頼んでください。",
  unknown: "招待リンクが正しくありません。リンク全体を開いているかを確認してください。",
}

export function meta() {
  return [{ title: "管理者の招待 - Zuke" }, { name: "robots", content: "noindex" }]
}

export default function AdminsInvite({ loaderData, actionData }: Route.ComponentProps) {
  const outcome = useInvitationOutcome(loaderData.signedIn, actionData?.outcome)

  return (
    <Page width="narrow">
      <Card>
        <PageHeading>管理者の招待</PageHeading>
        <div className="mt-4 flex flex-col gap-4">
          <Callout tone={outcome === null ? "info" : outcome === "already" ? "ok" : "critical"} role="status">
            {outcome === null ? "招待リンクを確認しています。" : SAID[outcome]}
          </Callout>
          {outcome !== null && <p className="text-fs-body-sm"><TextLink to="/">サービスの一覧へ</TextLink></p>}
        </div>
      </Card>
    </Page>
  )
}

/**
 * What the page found on opening it (`invitationStep`), read once per page
 * load. The value kept for signing in is taken out of `sessionStorage` when
 * it is acted on, so a second read would not find it again.
 */
let landing: InvitationStep | null = null

function landingOf(signedIn: boolean): InvitationStep {
  landing ??= invitationStep(signedIn, window.location.hash, kept())
  return landing
}

/**
 * `sessionStorage` throws where the browser blocks it. Then nothing is kept,
 * and a reader who has to sign in first opens the link again afterwards.
 */
function kept(): string | null {
  try {
    return window.sessionStorage.getItem(KEPT_INVITATION)
  } catch {
    return null
  }
}

function keep(token: string | null): void {
  try {
    if (token === null) window.sessionStorage.removeItem(KEPT_INVITATION)
    else window.sessionStorage.setItem(KEPT_INVITATION, token)
  } catch {
    // Blocked: see `kept`.
  }
}

function unchanging(): () => void {
  return () => undefined
}

/**
 * Acts on what the page found, once. Null until there is an outcome to show:
 * a value that is sent shows the action's outcome, and no value to send shows
 * `unknown`.
 */
function useInvitationOutcome(signedIn: boolean, answered: Shown | undefined): Shown | null {
  const submit = useSubmit()
  const started = useRef(false)
  const next = useSyncExternalStore(unchanging, () => landingOf(signedIn), () => null)
  useEffect(() => {
    // Once per page: React runs an effect twice in development.
    if (next === null || started.current) return
    started.current = true
    if (next.step === "sign-in") {
      keep(next.keep)
      const back = new URLSearchParams({ redirect: window.location.pathname })
      window.location.assign(`/auth/login?${back.toString()}`)
      return
    }
    if (next.step === "none") {
      keep(null)
      return
    }
    if (next.restore) {
      const { pathname, search } = window.location
      window.history.replaceState(window.history.state, "", `${pathname}${search}#${next.token}`)
    }
    void submit({ token: next.token }, { method: "post", replace: true })
  }, [next, submit])
  // Once the POST has been responded to the value is spent, whichever way: what
  // was kept for the sign-in is of no use to a later opening.
  useEffect(() => {
    if (answered !== undefined) keep(null)
  }, [answered])
  if (answered !== undefined) return answered
  return next?.step === "none" ? "unknown" : null
}
