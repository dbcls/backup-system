import { data, redirect } from "react-router"

import { readActor, requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { FirstSteps } from "~/services/first-steps"
import { type ListedService, listingOf, listingQueryOf } from "~/services/listing"
import { ServiceListing } from "~/services/listing-view"
import { cleanLabel, MAX_LABEL } from "~/services/names"
import { RegisterService } from "~/services/register-service"
import { createService, listServices } from "~/services/services.server"
import { dailyGrowth } from "~/services/sizes"
import { pairGrowths } from "~/services/sizes.server"
import { summariesOf } from "~/services/state.server"
import { buttonClass, Card, cn, ExternalLink, Icon, Page, PageHeading } from "~/ui"

import type { Route } from "./+types/home"

/**
 * The front page: the way to sign in for somebody who is not signed in, and
 * the services that the person may see for somebody who is.
 *
 * The state, the sizes and the destinations of a service are worked out from
 * its runs, so every service is read, and the address is applied to them here.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const actor = await readActor(request)
  if (actor === null) return { view: "sign-in" as const }
  const db = getDb()
  const now = new Date()
  const services = await listServices(db, actor)
  if (services.length === 0) return { view: "first" as const }
  const [summaries, labels, growths] = await Promise.all([
    summariesOf(db, services),
    destinationLabels(db),
    pairGrowths(db, services.map((one) => one.id), now),
  ])
  const all = services.map((one): ListedService => {
    const summary = summaries.get(one.id)
    return {
      id: one.id,
      label: one.label,
      status: summary?.status ?? "not-installed",
      restorableAt: summary?.restorableAt?.toISOString() ?? null,
      destinations: (summary?.destinations ?? []).map((name) => ({ name, label: labels.get(name) ?? null })),
      totalBytes: summary?.totalBytes ?? null,
      growthBytes: dailyGrowth(growths.get(one.id) ?? [], now),
      mine: one.mine,
    }
  })
  const query = listingQueryOf(new URL(request.url).searchParams)
  return { view: "list" as const, query, listing: listingOf(all, query), isAdmin: actor.isAdmin }
}

/**
 * Registers a service. Anybody who is signed in may, and becomes its first
 * owner. A service that is backed up goes on to the steps that put `zuke` on a
 * host. A service that is not has nothing to put on a host.
 */
export async function action({ request }: Route.ActionArgs) {
  const actor = await requireActor(request)
  const form = await request.formData()
  const typed = form.get("label")
  const label = typeof typed === "string" ? cleanLabel(typed) : null
  if (label === null) {
    return data({ message: `サービス名は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。` }, { status: 400 })
  }
  const backup = form.get("backup") !== "no"
  const id = await createService(getDb(), actor, { label, backup })
  return redirect(backup ? `/services/${id}/setup` : `/services/${id}`)
}

export default function Home({ loaderData, actionData }: Route.ComponentProps) {
  if (loaderData.view === "sign-in") return <SignIn />

  const register = <RegisterService refused={actionData ?? null} />
  if (loaderData.view === "first") return <Page><FirstSteps>{register}</FirstSteps></Page>

  return (
    <Page width="full">
      <Card>
        <div className="mb-5 flex items-start justify-between gap-6">
          <PageHeading>Services</PageHeading>
          {register}
        </div>
        <ServiceListing query={loaderData.query} listing={loaderData.listing} isAdmin={loaderData.isAdmin} />
      </Card>
    </Page>
  )
}

/** Where the DDBJ account is explained, and made. */
const DDBJ_ACCOUNT_URL = "https://www.ddbj.nig.ac.jp/ddbj-account.html"

/** What somebody who is not signed in sees: one card in the middle of the screen, with the way to sign in. */
function SignIn() {
  return (
    <main id="main" className="flex flex-1 items-center justify-center px-page-gutter py-10">
      <div className="flex w-90 max-w-full flex-col items-center gap-7 rounded-card border border-border-soft bg-surface px-8 pt-9 pb-7 shadow-card">
        <h1 className="font-mono text-fs-h1 leading-none font-medium tracking-brand text-ink">Zuke</h1>
        <a href="/auth/login" className={cn(buttonClass("primary", "md"), "w-full")}>
          <Icon name="log-in" />
          <span className="text-trim-cap">DDBJ account でログイン</span>
        </a>
        <p className="text-fs-label"><ExternalLink href={DDBJ_ACCOUNT_URL}>DDBJ account とは</ExternalLink></p>
      </div>
    </main>
  )
}
