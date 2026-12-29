import { requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import type { EventAction } from "~/db/schema"
import { COLUMN_LABEL, PRICE_SOURCE_LABEL, RECORDED_COLUMNS, type RecordedColumn, TIB } from "~/destinations/names"
import { listEvents } from "~/events.server"
import { formatNumber } from "~/format"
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
  return type === "admin" ? textOf(detail, "name") ?? textOf(detail, "accountName") : textOf(detail, "label")
}

/**
 * A number with every digit that the form takes, which is four after the
 * point: rounded to fewer, a small change would read as no change.
 */
function exact(value: number): string {
  const [whole, fraction] = String(Number(value.toFixed(4))).split(".")
  return fraction === undefined ? formatNumber(Number(whole)) : `${formatNumber(Number(whole))}.${fraction}`
}

/** A value of a column of a destination, as a record of a change has it, in the words of the screens. */
function columnValue(column: RecordedColumn, value: unknown): string {
  if (value === null || value === undefined || value === "") return column === "capacityBytes" ? "上限なし" : "なし"
  if (typeof value === "number") {
    if (column === "capacityBytes") return `${exact(value / TIB)} TiB`
    if (column === "storageYenPerTibMonth") return `${exact(value)} 円/TiB/月`
    if (column === "restoreYenPerTib") return `${exact(value)} 円/TiB`
    return String(value)
  }
  if (typeof value !== "string") return "?"
  return column === "priceSource" && (value === "manual" || value === "aws") ? PRICE_SOURCE_LABEL[value] : value
}

/** The changes of a destination that a record has, one on a line: the column, the value before, the value after. */
function changesOf(detail: Record<string, unknown>): string[] {
  const changes = detail.changes
  const lines: string[] = []
  if (typeof changes === "object" && changes !== null) {
    for (const column of RECORDED_COLUMNS) {
      const change = (changes as Record<string, unknown>)[column]
      if (typeof change !== "object" || change === null) continue
      const { before, after } = change as { before?: unknown, after?: unknown }
      lines.push(`${COLUMN_LABEL[column]}: ${columnValue(column, before)} → ${columnValue(column, after)}`)
    }
  }
  if (detail.descriptionChanged === true) lines.push("使い方の説明")
  return lines
}

const TARGET_TYPE: Record<string, string> = { slack: "Slack" }

/** What else a record says, one thing on a line. */
function aboutOf(action: EventAction, detail: Record<string, unknown>): string[] {
  const one = (text: string | null): string[] => text === null ? [] : [text]
  switch (action) {
    case "add-owner":
    case "remove-owner":
      return one(textOf(detail, "accountName"))
    case "grant-admin":
      return textOf(detail, "invitation") === null ? [] : ["招待リンク"]
    case "register-destination":
    case "delete-destination":
      return one(textOf(detail, "type"))
    case "update-destination":
      return changesOf(detail)
    case "register-notification-target":
    case "delete-notification-target": {
      const type = textOf(detail, "type")
      return one(type === null ? null : TARGET_TYPE[type] ?? type)
    }
    default:
      return []
  }
}

const ACTION_LABEL: Record<EventAction, string> = {
  "grant-admin": "管理者を追加",
  "revoke-admin": "管理者を削除",
  "register-service": "サービスを登録",
  "add-owner": "担当者を足す",
  "remove-owner": "担当者を外す",
  "reissue-token": "token を発行し直す",
  "register-destination": "保存先を登録",
  "update-destination": "保存先を変える",
  "close-destination": "保存先を新しく選べなくする",
  "reopen-destination": "保存先を選べるように戻す",
  "delete-destination": "保存先を削除",
  "register-notification-target": "通知先を登録",
  "delete-notification-target": "通知先を削除",
  "end-service": "サービスを終了にする",
  "reopen-service": "サービスの終了を取り消す",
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
        <Lead>誰が見られるかと、誰が結果を送れるかと、保存先と通知先を変えた操作の記録です。</Lead>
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
                        <Td>
                          {one.about.length === 0
                            ? <Soft>–</Soft>
                            : one.about.map((line) => <span key={line} className="block break-all">{line}</span>)}
                        </Td>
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
