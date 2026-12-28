import { requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import type { EventAction } from "~/db/schema"
import { listEvents } from "~/events.server"
import { Card, EmptyNotice, Instant, Lead, Mono, SectionHeading, Soft, Table, Td, Th, Tr } from "~/ui"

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
      subject: subjectOf(one.subjectType, one.detail),
      subjectId: one.subjectId,
      about: aboutOf(one.action, one.detail),
    })),
  }
}

function textOf(detail: Record<string, unknown>, key: string): string | null {
  const value = detail[key]
  return typeof value === "string" && value !== "" ? value : null
}

/** The name that the subject of a record had at the time. The id, which does not change, is beside it. */
function subjectOf(type: string, detail: Record<string, unknown>): string | null {
  return type === "service" ? textOf(detail, "label") : textOf(detail, "name") ?? textOf(detail, "accountName")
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

export function meta() {
  return [{ title: "操作の記録 - Zuke" }]
}

export default function Events({ loaderData }: Route.ComponentProps) {
  const { events, shown } = loaderData

  return (
    <Card>
      <SectionHeading>操作の記録</SectionHeading>
      <div className="mt-2">
        <Lead>誰が見られるかと、誰が結果を送れるかを変えた操作の記録です。</Lead>
      </div>
      <div className="mt-3">
        {events.length === 0
          ? <EmptyNotice>操作の記録はありません。</EmptyNotice>
          : (
              <>
                {events.length >= shown && <p className="mb-2 text-fs-label text-ink-soft">{`新しい順に ${shown} 件を表示しています。`}</p>}
                <Table caption="操作の記録">
                  <thead>
                    <tr>
                      <Th>日時</Th>
                      <Th>操作した人</Th>
                      <Th>操作</Th>
                      <Th>対象</Th>
                      <Th>詳細</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((one) => (
                      <Tr key={one.id}>
                        <Td nowrap><Instant iso={one.occurredAt} /></Td>
                        <Td>{one.actor}</Td>
                        <Td nowrap>{ACTION_LABEL[one.action]}</Td>
                        <Td>
                          {one.subject}
                          <span className="block text-fs-label break-all text-ink-soft"><Mono>{one.subjectId}</Mono></span>
                        </Td>
                        <Td>{one.about === "" ? <Soft>–</Soft> : one.about}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )}
      </div>
    </Card>
  )
}
