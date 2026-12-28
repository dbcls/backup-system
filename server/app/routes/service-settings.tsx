import { data, Form, redirect } from "react-router"

import { getDb } from "~/db/client.server"
import { ownedService } from "~/services/access.server"
import { cleanAccountName, cleanLabel, MAX_ACCOUNT_NAME, MAX_LABEL } from "~/services/names"
import { addOwner, findService, reissueToken, removeOwner, renameService } from "~/services/services.server"
import { Button, Callout, Card, ConfirmButton, Lead, Mono, SectionHeading, Table, Tag, Td, TextField, Tr } from "~/ui"

import type { Route } from "./+types/service-settings"

/** What an owner changes of a service now and then: its name, its owners, its token. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { actor, service } = await ownedService(request, params.id)
  return {
    service: { id: service.id, label: service.label, backup: service.backup },
    owners: service.owners.map((owner) => ({ ...owner, me: owner.accountName === actor.accountName })),
  }
}

const REFUSALS = {
  "label": { status: 400, message: `名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。` },
  "account-name": { status: 400, message: `DDBJ account の名前は、1 文字から ${MAX_ACCOUNT_NAME} 文字までで、空白を含めずに入力してください。` },
  "already": { status: 409, message: "その DDBJ account は、すでに担当者です。" },
  "absent": { status: 410, message: "その担当者は、すでに外されています。" },
  "last": { status: 409, message: "ログインしたことのある担当者が他にいないので、外せません。" },
  "unknown": { status: 400, message: "操作を受け付けられませんでした。" },
} as const

type Refusal = keyof typeof REFUSALS

function refused(reason: Refusal) {
  return data({ ok: false as const, reason, message: REFUSALS[reason].message }, { status: REFUSALS[reason].status })
}

function done(message: string) {
  return data({ ok: true as const, reason: null, message })
}

export async function action({ request, params }: Route.ActionArgs) {
  const { actor, service } = await ownedService(request, params.id)
  const db = getDb()
  const form = await request.formData()
  const typed = (name: string): string => {
    const value = form.get(name)
    return typeof value === "string" ? value : ""
  }
  switch (form.get("intent")) {
    case "rename": {
      const label = cleanLabel(typed("label"))
      if (label === null) return refused("label")
      await renameService(db, service.id, label)
      return done("名前を変えました。")
    }
    case "reissue-token":
      await reissueToken(db, actor, service)
      return done("token を発行し直しました。ホストの実行の設定を置き換えてください。")
    case "add-owner": {
      const accountName = cleanAccountName(typed("accountName"))
      if (accountName === null) return refused("account-name")
      if (await addOwner(db, actor, service, accountName) === "already") return refused("already")
      return done(`${accountName} を担当者に足しました。`)
    }
    case "remove-owner": {
      const outcome = await removeOwner(db, actor, service, typed("ownerId"))
      if (outcome === "absent" || outcome === "last") return refused(outcome)
      // Somebody who removed themselves may not see the service any more.
      if (await findService(db, actor, service.id) === null) return redirect("/")
      return done("担当者を外しました。")
    }
    default:
      return refused("unknown")
  }
}

export default function ServiceSettings({ loaderData, actionData }: Route.ComponentProps) {
  const { service, owners } = loaderData
  // The refusal of a field is shown at the field, and every other answer at the top.
  const atField: Refusal[] = ["label", "account-name", "already"]
  const atTop = actionData !== undefined && (actionData.ok || !atField.includes(actionData.reason))

  return (
    <>
      {actionData !== undefined && atTop && (
        <Callout tone={actionData.ok ? "ok" : "critical"} role={actionData.ok ? "status" : "alert"}>{actionData.message}</Callout>
      )}

      <Card>
        <SectionHeading>名前</SectionHeading>
        <div className="mt-2">
          <Lead>名前を変えても、ホストの実行の設定と、保存先の置き場は変わりません。</Lead>
        </div>
        <Form method="post" className="mt-4 flex items-start gap-2">
          <input type="hidden" name="intent" value="rename" />
          <TextField
            key={service.label}
            label="サービスの名前"
            name="label"
            defaultValue={service.label}
            maxLength={MAX_LABEL}
            required
            error={actionData?.reason === "label" ? actionData.message : null}
          />
          <div className="pt-[1.6rem]"><Button size="md">名前を変える</Button></div>
        </Form>
      </Card>

      <Card>
        <SectionHeading>担当者</SectionHeading>
        <div className="mt-2">
          <Lead>担当者は全員、このサービスを見ることも、変えることもできます。足された人は、ログインすると、一覧にこのサービスが表示されます。</Lead>
        </div>
        <div className="mt-3">
          <Table caption="担当者">
            <tbody>
              {owners.map((owner) => (
                <Tr key={owner.id}>
                  <Td>
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Mono>{owner.accountName}</Mono>
                      {owner.me && <Tag>自分</Tag>}
                      {!owner.signedIn && <Tag>まだログインしていません</Tag>}
                    </span>
                  </Td>
                  <Td align="right">
                    <ConfirmButton
                      label="外す"
                      kind="quiet"
                      size="xs"
                      title={`${owner.accountName} を担当者から外しますか`}
                      confirm="外す"
                      fields={{ intent: "remove-owner", ownerId: owner.id }}
                    >
                      {owner.me
                        ? "自分を外すと、このサービスを見られなくなります。"
                        : "外された人は、このサービスを見られなくなります。"}
                    </ConfirmButton>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
        <Form method="post" className="mt-5 flex items-start gap-2" key={owners.length}>
          <input type="hidden" name="intent" value="add-owner" />
          <TextField
            label="足す人の DDBJ account の名前"
            name="accountName"
            maxLength={MAX_ACCOUNT_NAME}
            required
            mono
            width="short"
            error={actionData?.reason === "account-name" || actionData?.reason === "already" ? actionData.message : null}
          />
          <div className="pt-[1.6rem]"><Button size="md">担当者に足す</Button></div>
        </Form>
      </Card>

      {service.backup && (
        <Card>
          <SectionHeading>token</SectionHeading>
          <div className="mt-2">
            <Lead>
              <Mono>zuke</Mono>
              {" が、結果を送るときに使う値です。実行の設定に入っています。token が他の人に渡ったときに、発行し直します。"}
            </Lead>
          </div>
          <div className="mt-4">
            <ConfirmButton label="token を発行し直す" title="token を発行し直しますか" confirm="発行し直す" fields={{ intent: "reissue-token" }}>
              今の token を書いた実行の設定からは、結果を送れなくなります。発行し直した後に、全てのホストの実行の設定を置き換えてください。
            </ConfirmButton>
          </div>
        </Card>
      )}
    </>
  )
}
