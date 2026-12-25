import { data, Form, redirect } from "react-router"

import { requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { cleanLabel, MAX_LABEL } from "~/services/names"
import { createService } from "~/services/services.server"

import type { Route } from "./+types/services-new"

/** Registering a service. Anybody who is signed in may, and becomes its first owner. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireActor(request)
  return null
}

export async function action({ request }: Route.ActionArgs) {
  const actor = await requireActor(request)
  const form = await request.formData()
  const typed = form.get("label")
  const label = typeof typed === "string" ? cleanLabel(typed) : null
  if (label === null) {
    return data({ message: `名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。` }, { status: 400 })
  }
  const id = await createService(getDb(), actor, { label, backup: form.get("backup") !== "no" })
  return redirect(`/services/${id}`)
}

export default function NewService({ actionData }: Route.ComponentProps) {
  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="mb-4 text-2xl font-bold">サービスを登録する</h1>
      <Form method="post" className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <span>名前</span>
          <input className="rounded border p-2" name="label" maxLength={MAX_LABEL} required />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend>backup</legend>
          <label>
            <input type="radio" name="backup" value="yes" defaultChecked />
            {" "}
            backup する
          </label>
          <label>
            <input type="radio" name="backup" value="no" />
            {" "}
            backup しない (データを入力から作り直せるサービス)
          </label>
        </fieldset>
        {actionData !== undefined && <p role="alert" className="text-red-700">{actionData.message}</p>}
        <div><button className="rounded border px-3 py-1">登録する</button></div>
      </Form>
    </main>
  )
}
