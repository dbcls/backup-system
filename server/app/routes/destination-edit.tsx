import { data, redirect } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { priceFetchEnabled } from "~/config.server"
import { getDb } from "~/db/client.server"
import { findDestination, updateDestination } from "~/destinations/destinations.server"
import { DestinationForm } from "~/destinations/form"
import { checkDestinationForm, formValues, valuesOf } from "~/destinations/form.server"
import { fetchJsonForForm } from "~/prices/store.server"
import { ArrowLink, Callout, Card, Lead, Page, PageHeading } from "~/ui"

import type { Route } from "./+types/destination-edit"

async function destinationOf(name: string) {
  const found = await findDestination(getDb(), name)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  return found
}

/** Changing a destination. Only an administrator may. The name and the type stay. */
export async function loader({ request, params }: Route.LoaderArgs) {
  await requireAdmin(request)
  const found = await destinationOf(params.name)
  return { name: found.name, label: found.label, type: found.place.type, values: valuesOf(found) }
}

export async function action({ request, params }: Route.ActionArgs) {
  const actor = await requireAdmin(request)
  const db = getDb()
  const found = await destinationOf(params.name)
  const values = formValues(await request.formData())
  const checked = await checkDestinationForm(db, values, { name: found.name, type: found.place.type }, priceFetchEnabled(process.env) ? fetchJsonForForm : null)
  if (!checked.ok) return data({ values, errors: checked.errors }, { status: 400 })
  if (await updateDestination(db, actor, checked.input) === "absent") throw new Response(null, { status: 404, statusText: "Not Found" })
  return redirect(`/destinations/${found.name}`)
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${loaderData.label} を編集 - Zuke` }]
}

export default function EditDestination({ loaderData, actionData }: Route.ComponentProps) {
  const { name, label, type, values } = loaderData
  const back = `/destinations/${name}`

  return (
    <Page>
      <Card>
        <ArrowLink back to={back}>{label}</ArrowLink>
        <div className="mt-3"><PageHeading>保存先を編集</PageHeading></div>
        <div className="mt-3">
          <Lead>接続先の変更は、担当者がホストの zuke.json を置き換えるまで反映されません。</Lead>
        </div>
      </Card>
      {actionData !== undefined && <Callout tone="critical" role="alert">入力内容を確認してください。</Callout>}
      <DestinationForm fixed={{ name, type }} values={actionData?.values ?? values} errors={actionData?.errors ?? {}} submit={{ text: "保存", icon: "save" }} cancelTo={back} />
    </Page>
  )
}
