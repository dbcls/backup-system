import { data, Form } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { cleanSlackWebhookUrl, hasWebhookAddress, MAX_WEBHOOK_URL } from "~/notifications/names"
import { createNotificationTarget, deleteNotificationTarget, listNotificationTargets } from "~/notifications/targets.server"
import { cleanLabel, MAX_LABEL } from "~/services/names"
import { Button, Callout, Card, ConfirmButton, EmptyNotice, Instant, Lead, Mono, SectionHeading, Table, Td, TextField, Th, Tr } from "~/ui"

import type { Route } from "./+types/notifications"

/**
 * The notification targets, for administrators only. The address of each one
 * is shown whole: the screen is the only place to look it up.
 */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  const targets = await listNotificationTargets(getDb())
  return {
    targets: targets.map((one) => ({ id: one.id, type: one.type, label: one.label, url: one.url, createdAt: one.createdAt.toISOString() })),
  }
}

const REFUSALS = {
  label: { status: 400, message: `表示の名前は、1 文字から ${MAX_LABEL} 文字までで、改行を含めずに入力してください。Webhook の URL は、表示の名前に入力しないでください。` },
  url: { status: 400, message: "Slack の Webhook の URL (https://hooks.slack.com/services/ で始まる URL) を入力してください。" },
  taken: { status: 409, message: "その URL の通知先は、すでにあります。" },
  absent: { status: 410, message: "その通知先は、すでに削除されています。" },
} as const

type Refusal = keyof typeof REFUSALS

function refused(reason: Refusal) {
  return data({ ok: false as const, reason, message: REFUSALS[reason].message }, { status: REFUSALS[reason].status })
}

function done(message: string) {
  return data({ ok: true as const, reason: null, message })
}

export async function action({ request }: Route.ActionArgs) {
  const actor = await requireAdmin(request)
  const db = getDb()
  const form = await request.formData()
  const typed = (name: string): string => {
    const value = form.get(name)
    return typeof value === "string" ? value : ""
  }
  switch (form.get("intent")) {
    case "register": {
      const label = cleanLabel(typed("label"))
      if (label === null || hasWebhookAddress(label)) return refused("label")
      const url = cleanSlackWebhookUrl(typed("url"))
      if (url === null) return refused("url")
      if (await createNotificationTarget(db, actor, { type: "slack", label, url }) === "taken") return refused("taken")
      return done(`${label} を登録しました。`)
    }
    case "delete":
      if (await deleteNotificationTarget(db, actor, typed("id")) === "absent") return refused("absent")
      return done("通知先を削除しました。")
    default:
      throw new Response(null, { status: 400, statusText: "Bad Request" })
  }
}

const TYPE_LABEL = { slack: "Slack" } as const

export function meta() {
  return [{ title: "通知先 - Zuke" }]
}

export default function Notifications({ loaderData, actionData }: Route.ComponentProps) {
  const { targets } = loaderData
  const atTop = actionData !== undefined && (actionData.ok || actionData.reason === "absent")

  return (
    <>
      {actionData !== undefined && atTop && (
        <Callout tone={actionData.ok ? "ok" : "critical"} role={actionData.ok ? "status" : "alert"}>{actionData.message}</Callout>
      )}

      <Card>
        <SectionHeading>通知先</SectionHeading>
        <div className="mt-2">
          <Lead>Zuke server が、失敗と、結果が届かないことを通知する先です。宛先を知っている人は、その channel に書き込めます。</Lead>
        </div>
        <div className="mt-3">
          {targets.length === 0
            ? <EmptyNotice>通知先は、まだ登録されていません。</EmptyNotice>
            : (
                <Table caption="通知先">
                  <thead>
                    <tr>
                      <Th>表示の名前</Th>
                      <Th>種類</Th>
                      <Th>宛先</Th>
                      <Th>登録した日時</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {targets.map((one) => (
                      <Tr key={one.id}>
                        <Td>{one.label}</Td>
                        <Td nowrap>{TYPE_LABEL[one.type]}</Td>
                        <Td><span className="break-all"><Mono>{one.url}</Mono></span></Td>
                        <Td nowrap><Instant iso={one.createdAt} /></Td>
                        <Td align="right">
                          <ConfirmButton
                            label="削除"
                            icon="trash"
                            kind="quiet"
                            size="xs"
                            title={`${one.label} を削除しますか`}
                            confirm="削除"
                            fields={{ intent: "delete", id: one.id }}
                          >
                            削除した通知先には、通知を送らなくなります。
                          </ConfirmButton>
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
        </div>
      </Card>

      <Card>
        <SectionHeading>通知先を登録</SectionHeading>
        <div className="mt-2">
          <Lead>宛先を変えるときは、通知先を削除して、登録し直します。</Lead>
        </div>
        <Form method="post" className="mt-4 flex flex-col gap-5" key={targets.length}>
          <input type="hidden" name="intent" value="register" />
          <TextField
            label="表示の名前"
            name="label"
            maxLength={MAX_LABEL}
            required
            error={actionData?.reason === "label" ? actionData.message : null}
            hint="どの channel に届くかが分かる名前にします。"
          />
          <TextField
            label="Slack の Webhook の URL"
            name="url"
            maxLength={MAX_WEBHOOK_URL}
            required
            mono
            placeholder="https://hooks.slack.com/services/..."
            error={actionData?.reason === "url" || actionData?.reason === "taken" ? actionData.message : null}
          />
          <div><Button kind="primary" size="md" icon="plus">登録</Button></div>
        </Form>
      </Card>
    </>
  )
}
