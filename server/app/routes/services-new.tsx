import { data, Form, redirect } from "react-router"

import { requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { cleanLabel, MAX_LABEL } from "~/services/names"
import { createService } from "~/services/services.server"
import { Breadcrumb, Button, Card, Choice, ChoiceGroup, Lead, Page, PageHeading, TextField } from "~/ui"

import type { Route } from "./+types/services-new"

/** Registering a service. Anybody who is signed in may, and becomes its first owner. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireActor(request)
  return null
}

/**
 * A service that is backed up goes on to the steps that put `zuke` on a host.
 * A service that is not has nothing to put on a host.
 */
export async function action({ request }: Route.ActionArgs) {
  const actor = await requireActor(request)
  const form = await request.formData()
  const typed = form.get("label")
  const label = typeof typed === "string" ? cleanLabel(typed) : null
  if (label === null) {
    return data({ message: `名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。` }, { status: 400 })
  }
  const backup = form.get("backup") !== "no"
  const id = await createService(getDb(), actor, { label, backup })
  return redirect(backup ? `/services/${id}/setup` : `/services/${id}`)
}

export function meta() {
  return [{ title: "サービスの登録 - Zuke" }]
}

export default function NewService({ actionData }: Route.ComponentProps) {
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ label: "サービス", to: "/" }, { label: "サービスの登録" }]} />
      <Card>
        <PageHeading>サービスを登録する</PageHeading>
        <div className="mt-3">
          <Lead>登録した人が、最初の担当者になります。名前は、後から変えられます。</Lead>
        </div>
        <Form method="post" className="mt-6 flex flex-col gap-6">
          <TextField label="名前" name="label" maxLength={MAX_LABEL} required error={actionData?.message ?? null} hint={`${MAX_LABEL} 文字までの 1 行で入力します。`} />
          <ChoiceGroup legend="backup">
            <Choice name="backup" value="yes" label="backup する" sub="ホストの directory を、保存先に写します。" defaultChecked />
            <Choice name="backup" value="no" label="backup しない" sub="データを入力から作り直せるサービスです。一覧に「backup しない」と表示します。" />
          </ChoiceGroup>
          <div><Button kind="primary" size="md">登録する</Button></div>
        </Form>
      </Card>
    </Page>
  )
}
