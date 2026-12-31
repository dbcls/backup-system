import { requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import type { EventAction } from "~/db/schema"
import { COLUMN_LABEL, PRICE_SOURCE_LABEL, RECORDED_COLUMNS, type RecordedColumn, TIB } from "~/destinations/names"
import { ACTION_LABEL, EVENT_LIST_PATH, EVENT_LIST_SIZES, eventListPath, type EventListQuery, eventListQueryOf, LISTED_ACTIONS } from "~/event-list"
import { countEvents, listEvents } from "~/events.server"
import { formatNumber } from "~/format"
import { Card, Chooser, type Condition, Conditions, EmptyNotice, Instant, Mono, Pager, RefineChoice, RefinedList, RefineGroup, SectionHeading, Table, Td, Th, toggled, Tr, useAsked } from "~/ui"

import type { Route } from "./+types/events"

/** The record of the operations, for administrators only. */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  const db = getDb()
  const query = eventListQueryOf(new URL(request.url).searchParams)
  const counts = await countEvents(db)
  const total = [...counts].reduce((sum, [action, count]) => query.actions.length === 0 || query.actions.includes(action) ? sum + count : sum, 0)
  const page = Math.min(query.page, Math.max(1, Math.ceil(total / query.size)))
  const events = await listEvents(db, { offset: (page - 1) * query.size, limit: query.size }, query.actions)
  return {
    query,
    any: counts.size > 0,
    total,
    page,
    /** The kinds of operation that somebody did, and the ones that the address names. */
    choices: LISTED_ACTIONS.flatMap((action) => {
      const count = counts.get(action) ?? 0
      return count > 0 || query.actions.includes(action) ? [{ action, count }] : []
    }),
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
  if (detail.descriptionChanged === true) lines.push("使い方")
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

export function meta() {
  return [{ title: "操作履歴 - Zuke" }]
}

function Pane({ query, choices, conditions, ask }: { query: EventListQuery, choices: { action: EventAction, count: number }[], conditions: Condition[], ask: (query: EventListQuery) => void }) {
  return (
    <>
      <Conditions items={conditions} clear={eventListPath({ actions: [], size: query.size, page: 1 })} />
      <RefineGroup label="操作">
        {choices.map(({ action, count }) => (
          <RefineChoice key={action} name="action" value={action} checked={query.actions.includes(action)} count={count} onChange={() => { ask({ ...query, actions: toggled(query.actions, action), page: 1 }) }}>
            {ACTION_LABEL[action]}
          </RefineChoice>
        ))}
      </RefineGroup>
    </>
  )
}

export default function Events({ loaderData }: Route.ComponentProps) {
  const { any, total, page, choices, events } = loaderData
  const { shown: query, ask, busy } = useAsked(loaderData.query, { screen: EVENT_LIST_PATH, pathOf: eventListPath, queryOf: eventListQueryOf })
  const conditions = query.actions.map((one) => ({ about: "操作", value: ACTION_LABEL[one], without: eventListPath({ ...query, actions: toggled(query.actions, one), page: 1 }) }))
  const pages = <Pager page={page} perPage={query.size} total={total} at={(one) => eventListPath({ ...query, page: one })} />

  return (
    <Card>
      <SectionHeading>操作履歴</SectionHeading>
      {any
        ? (
            <div className="mt-3">
              <RefinedList
                pane={<Pane query={query} choices={choices} conditions={conditions} ask={ask} />}
                conditions={conditions.length}
                tools={(
                  <>
                    <Chooser label="表示件数" options={EVENT_LIST_SIZES.map((size) => ({ label: String(size), to: eventListPath({ ...query, size, page: 1 }), chosen: size === query.size }))} />
                    {pages}
                  </>
                )}
                pages={pages}
                busy={busy}
              >
                <Table caption="操作履歴">
                  <thead>
                    <tr>
                      <Th>日時</Th>
                      <Th>操作者</Th>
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
                        <Td>{one.about.map((line) => <span key={line} className="block break-all">{line}</span>)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
                {events.length === 0 && <EmptyNotice>条件に合う操作はありません。</EmptyNotice>}
              </RefinedList>
            </div>
          )
        : <EmptyNotice>まだありません。</EmptyNotice>}
    </Card>
  )
}
