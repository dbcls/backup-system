import { data, Form } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { listAdmins, revokeAdminOnScreen } from "~/auth/admins.server"
import { invitationPath } from "~/auth/invitation-link"
import { cancelInvitation, createInvitation, openInvitations } from "~/auth/invitations.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { Button, Callout, Card, CodeBlock, ConfirmButton, EmptyNotice, Instant, Lead, Mono, SectionHeading, Table, Td, Th, Tr } from "~/ui"

import type { Route } from "./+types/admins"

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  const db = getDb()
  const [admins, invitations] = await Promise.all([listAdmins(db), openInvitations(db)])
  return {
    admins: admins.map((admin) => ({
      ...admin,
      since: admin.since.toISOString(),
      lastSeen: admin.lastSeen?.toISOString() ?? null,
    })),
    invitations: invitations.map((one) => ({
      id: one.id,
      createdByName: one.createdByName,
      createdAt: one.createdAt.toISOString(),
      expiresAt: one.expiresAt.toISOString(),
    })),
  }
}

export type AdminsAnswer =
  | { status: "ok", done: "invited", link: string }
  | { status: "ok", done: "cancelled" | "revoked" }
  | { status: "refused", reason: "absent" | "self" | "last" | "gone" }

/**
 * A refusal about a row that is not there any more is 410, and one that the
 * rules keep is 409.
 */
const REFUSAL_STATUS = { absent: 410, gone: 410, self: 409, last: 409 } as const

/**
 * Inviting, and taking away, from the list of administrators. The rules that
 * keep somebody able to administer from the screen are in `revokeAdminOnScreen`.
 *
 * **A new link is in the answer and nowhere else**: only its hash is kept, so
 * this is the one moment it can be shown.
 */
export async function action({ request }: Route.ActionArgs) {
  const answer = await adminsAnswer(request)
  return data(answer, { status: answer.status === "ok" ? 200 : REFUSAL_STATUS[answer.reason] })
}

async function adminsAnswer(request: Request): Promise<AdminsAnswer> {
  const actor = await requireAdmin(request)
  const form = await request.formData()
  const intent = form.get("intent")
  const typed = (name: string): string => {
    const value = form.get(name)
    return typeof value === "string" ? value.trim() : ""
  }
  const db = getDb()

  if (intent === "create-invitation") {
    const token = await createInvitation(db, actor)
    const { publicUrl } = loadConfig(process.env)
    return { status: "ok", done: "invited", link: `${publicUrl}${invitationPath(token)}` }
  }
  if (intent === "cancel-invitation") {
    return await cancelInvitation(db, typed("invitationId"))
      ? { status: "ok", done: "cancelled" }
      : { status: "refused", reason: "gone" }
  }
  if (intent === "revoke-admin") {
    const outcome = await revokeAdminOnScreen(db, actor, typed("sub"))
    return outcome === "revoked"
      ? { status: "ok", done: "revoked" }
      : { status: "refused", reason: outcome }
  }
  throw new Response(null, { status: 400, statusText: "Bad Request" })
}

const SAID = {
  invited: "招待リンクを作りました。",
  cancelled: "招待リンクを削除しました。",
  revoked: "管理者から外しました。",
  absent: "この人は、すでに管理者ではありません。",
  gone: "この招待リンクは、すでに使われたか、取り消されています。",
  self: "自分自身は、管理者から外せません。",
  last: "最後の 1 人は、管理者から外せません。",
} as const

export function meta() {
  return [{ title: "管理者 - Zuke" }]
}

export default function Admins({ loaderData, actionData }: Route.ComponentProps) {
  const { admins, invitations } = loaderData
  const refused = actionData?.status === "refused"

  return (
    <>
      {actionData !== undefined && (
        <Callout tone={refused ? "critical" : "ok"} role={refused ? "alert" : "status"}>
          {SAID[actionData.status === "ok" ? actionData.done : actionData.reason]}
        </Callout>
      )}

      <Card>
        <SectionHeading>管理者</SectionHeading>
        <div className="mt-2">
          <Lead>管理者は、全てのサービスを見て、保存先と通知先を登録します。自分自身と、最後の 1 人は外せません。</Lead>
        </div>
        <div className="mt-3">
          <Table caption="管理者">
            <thead>
              <tr>
                <Th>DDBJ account の名前</Th>
                <Th>表示の名前</Th>
                <Th>追加した日時</Th>
                <Th>最後に使った日時</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {admins.map((admin) => (
                <Tr key={admin.sub}>
                  <Td nowrap><Mono>{admin.accountName}</Mono></Td>
                  <Td>{admin.name}</Td>
                  <Td nowrap><Instant iso={admin.since} /></Td>
                  <Td nowrap><Instant iso={admin.lastSeen} /></Td>
                  <Td align="right">
                    <ConfirmButton
                      label="外す"
                      icon="user-minus"
                      kind="quiet"
                      size="xs"
                      title={`${admin.name} を管理者から外しますか`}
                      confirm="外す"
                      fields={{ intent: "revoke-admin", sub: admin.sub }}
                    >
                      外された人は、担当者でないサービスを見られなくなります。
                    </ConfirmButton>
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      </Card>

      <Card>
        <SectionHeading>招待リンク</SectionHeading>
        <div className="mt-2">
          <Lead>招待リンクを開いてログインした人が、管理者になります。1 回だけ使え、7 日で期限が切れます。</Lead>
        </div>
        <Form method="post" className="mt-4">
          <Button name="intent" value="create-invitation" icon="plus">招待リンクを作成</Button>
        </Form>
        {actionData?.status === "ok" && actionData.done === "invited" && (
          <div className="mt-4 flex flex-col gap-2">
            <Callout tone="warn">このリンクは、今だけ表示します。コピーして、招待する相手に渡してください。</Callout>
            <CodeBlock label="招待リンク">{actionData.link}</CodeBlock>
          </div>
        )}
        <div className="mt-4">
          {invitations.length === 0
            ? <EmptyNotice>使える招待リンクはありません。</EmptyNotice>
            : (
                <Table caption="使える招待リンク">
                  <thead>
                    <tr>
                      <Th>作った人</Th>
                      <Th>作った日時</Th>
                      <Th>期限</Th>
                      <Th />
                    </tr>
                  </thead>
                  <tbody>
                    {invitations.map((one) => (
                      <Tr key={one.id}>
                        <Td>{one.createdByName}</Td>
                        <Td nowrap><Instant iso={one.createdAt} /></Td>
                        <Td nowrap><Instant iso={one.expiresAt} /></Td>
                        <Td align="right">
                          <ConfirmButton
                            label="削除"
                            icon="trash"
                            kind="quiet"
                            size="xs"
                            title="この招待リンクを削除しますか"
                            confirm="削除"
                            fields={{ intent: "cancel-invitation", invitationId: one.id }}
                          >
                            削除したリンクを開いても、管理者になりません。
                          </ConfirmButton>
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
        </div>
      </Card>
    </>
  )
}
