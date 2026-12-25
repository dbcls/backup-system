import { requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import type { EventAction } from "~/db/schema"
import { listEvents } from "~/events.server"
import { formatInstant } from "~/format"

import type { Route } from "./+types/events"

/** The records that the page shows: the newest ones. */
const EVENTS_SHOWN = 200

/** The record of the operations, for administrators only. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  const events = await listEvents(getDb(), EVENTS_SHOWN)
  return {
    shown: EVENTS_SHOWN,
    events: events.map((one) => ({
      id: one.id,
      occurredAt: one.occurredAt.toISOString(),
      actor: one.actorAccountName === "" ? one.actorName : `${one.actorName} (${one.actorAccountName})`,
      action: one.action,
      subject: subjectOf(one.subjectType, one.subjectId, one.detail),
      about: aboutOf(one.action, one.detail),
    })),
  }
}

function textOf(detail: Record<string, unknown>, key: string): string | null {
  const value = detail[key]
  return typeof value === "string" && value !== "" ? value : null
}

/** What a record was about: the name at the time, with the id that does not change. */
function subjectOf(type: string, id: string, detail: Record<string, unknown>): string {
  const name = type === "service" ? textOf(detail, "label") : textOf(detail, "name") ?? textOf(detail, "accountName")
  return name === null ? id : `${name} (${id})`
}

/** What else a record says, for the operations that are about one owner of a service. */
function aboutOf(action: EventAction, detail: Record<string, unknown>): string {
  if (action === "add-owner" || action === "remove-owner") return textOf(detail, "accountName") ?? ""
  if (action === "grant-admin" && textOf(detail, "invitation") !== null) return "招待リンク"
  return ""
}

const ACTION_LABEL: Record<EventAction, string> = {
  "grant-admin": "管理者を追加",
  "revoke-admin": "管理者を削除",
  "register-service": "サービスを登録",
  "add-owner": "担当者を足す",
  "remove-owner": "担当者を外す",
  "reissue-token": "token を発行し直す",
}

export default function Events({ loaderData }: Route.ComponentProps) {
  const { events, shown } = loaderData

  return (
    <main className="mx-auto max-w-5xl p-6">
      <h1 className="mb-4 text-2xl font-bold">操作の記録</h1>
      {events.length === 0
        ? <p>操作の記録はありません。</p>
        : (
            <>
              {events.length >= shown && <p className="mb-2 text-sm">{`新しい順に ${shown} 件を表示しています。`}</p>}
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">日時</th>
                    <th className="p-2">操作した人</th>
                    <th className="p-2">操作</th>
                    <th className="p-2">対象</th>
                    <th className="p-2">詳細</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((one) => (
                    <tr key={one.id} className="border-b align-top">
                      <td className="p-2">{formatInstant(one.occurredAt)}</td>
                      <td className="p-2">{one.actor}</td>
                      <td className="p-2">{ACTION_LABEL[one.action]}</td>
                      <td className="p-2">{one.subject}</td>
                      <td className="p-2">{one.about}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
    </main>
  )
}
