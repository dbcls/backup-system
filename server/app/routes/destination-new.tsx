import { data, redirect } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { priceFetchEnabled } from "~/config.server"
import { getDb } from "~/db/client.server"
import { createDestination } from "~/destinations/destinations.server"
import { DestinationForm } from "~/destinations/form"
import { checkDestinationForm, formValues } from "~/destinations/form.server"
import { fetchJsonForForm } from "~/prices/store.server"
import { Breadcrumb, Callout, Card, Lead, Page, PageHeading } from "~/ui"

import type { Route } from "./+types/destination-new"

/** Registering a destination. Only an administrator may. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  return null
}

export async function action({ request }: Route.ActionArgs) {
  const actor = await requireAdmin(request)
  const db = getDb()
  const values = formValues(await request.formData())
  const checked = await checkDestinationForm(db, values, null, priceFetchEnabled(process.env) ? fetchJsonForForm : null)
  if (!checked.ok) return data({ values, errors: checked.errors }, { status: 400 })
  if (await createDestination(db, actor, checked.input) === "taken") {
    return data({ values, errors: { name: "その名前の保存先は、すでにあります。" } }, { status: 409 })
  }
  return redirect(`/destinations/${checked.input.name}`)
}

export function meta() {
  return [{ title: "保存先の登録 - Zuke" }]
}

export default function NewDestination({ actionData }: Route.ComponentProps) {
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: "保存先", to: "/destinations" }, { label: "保存先の登録" }]} />
      <Card>
        <PageHeading>保存先を登録</PageHeading>
        <div className="mt-3">
          <Lead>担当者が、ポリシーの調整で選べる保存先を登録します。保存先の鍵は、Zuke server に登録しません。</Lead>
        </div>
      </Card>
      {actionData !== undefined && <Callout tone="critical" role="alert">入力した内容を、確かめてください。</Callout>}
      <DestinationForm fixed={null} values={actionData?.values ?? {}} errors={actionData?.errors ?? {}} submit={{ text: "登録", icon: "plus" }} cancelTo="/destinations" />
    </Page>
  )
}
