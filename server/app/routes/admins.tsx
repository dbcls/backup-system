import { data, Form } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { listAdmins, revokeAdminOnScreen } from "~/auth/admins.server"
import { invitationPath } from "~/auth/invitation-link"
import { cancelInvitation, createInvitation, openInvitations } from "~/auth/invitations.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"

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
  cancelled: "招待リンクを取り消しました。",
  revoked: "管理者から外しました。",
  absent: "この人は、すでに管理者ではありません。",
  gone: "この招待リンクは、すでに使われたか、取り消されています。",
  self: "自分自身は、管理者から外せません。",
  last: "最後の 1 人は、管理者から外せません。",
} as const

export function meta() {
  return [{ title: "管理者 - Zuke" }]
}

/** The same text on the server and in every browser, whatever its time zone. */
const TIME = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
})

function time(value: string): string {
  return TIME.format(new Date(value))
}

function confirmed(question: string) {
  return (event: React.SyntheticEvent) => {
    if (!window.confirm(question)) event.preventDefault()
  }
}

const CELL = "border-b px-2 py-1 text-left"
const BUTTON = "rounded border px-2 py-1"

export default function Admins({ loaderData, actionData }: Route.ComponentProps) {
  const { admins, invitations } = loaderData

  return (
    <main className="space-y-6 p-4">
      <h1 className="text-xl font-bold">管理者</h1>
      {actionData !== undefined && (
        <p role="status">{SAID[actionData.status === "ok" ? actionData.done : actionData.reason]}</p>
      )}

      <table>
        <thead>
          <tr>
            <th className={CELL}>アカウント名</th>
            <th className={CELL}>表示名</th>
            <th className={CELL}>追加日時</th>
            <th className={CELL}>最終利用日時</th>
            <th className={CELL}>操作</th>
          </tr>
        </thead>
        <tbody>
          {admins.map((admin) => (
            <tr key={admin.sub}>
              <td className={CELL}>{admin.accountName}</td>
              <td className={CELL}>{admin.name}</td>
              <td className={CELL}>{time(admin.since)}</td>
              <td className={CELL}>{admin.lastSeen === null ? "なし" : time(admin.lastSeen)}</td>
              <td className={CELL}>
                <Form method="post" onSubmit={confirmed(`${admin.name} を管理者から外しますか?`)}>
                  <input type="hidden" name="sub" value={admin.sub} />
                  <button className={BUTTON} name="intent" value="revoke-admin">外す</button>
                </Form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="space-y-2">
        <h2 className="font-bold">招待リンク</h2>
        <p>招待リンクを開いてログインした人が、管理者になります。1 回だけ使え、7 日で期限が切れます。</p>
        <Form method="post">
          <button className={BUTTON} name="intent" value="create-invitation">招待リンクを作る</button>
        </Form>
        {actionData?.status === "ok" && actionData.done === "invited" && (
          <p>
            このリンクは今だけ表示します。
            <code className="block break-all">{actionData.link}</code>
          </p>
        )}
        {invitations.length === 0
          ? <p>使える招待リンクはありません。</p>
          : (
              <table>
                <thead>
                  <tr>
                    <th className={CELL}>作った人</th>
                    <th className={CELL}>作成日時</th>
                    <th className={CELL}>期限</th>
                    <th className={CELL}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((one) => (
                    <tr key={one.id}>
                      <td className={CELL}>{one.createdByName}</td>
                      <td className={CELL}>{time(one.createdAt)}</td>
                      <td className={CELL}>{time(one.expiresAt)}</td>
                      <td className={CELL}>
                        <Form method="post" onSubmit={confirmed("この招待リンクを取り消しますか?")}>
                          <input type="hidden" name="invitationId" value={one.id} />
                          <button className={BUTTON} name="intent" value="cancel-invitation">取り消す</button>
                        </Form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
      </section>
    </main>
  )
}
