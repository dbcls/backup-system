import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { seenService } from "~/services/access.server"
import { HISTORY_SIZES, historyCounts, historyPath, type HistoryQuery, historyQueryOf, PLAIN_HISTORY } from "~/services/history"
import { runLineView } from "~/services/run-lines.server"
import { RunLinesTable } from "~/services/run-views"
import { runGroups, runsOf } from "~/services/state.server"
import { RUN_STATUS, RunStatusTag } from "~/services/status-view"
import { Card, Chooser, type Condition, Conditions, EmptyNotice, Pager, RefineChoice, RefinedList, RefineGroup, SectionHeading, toggled, useAsked } from "~/ui"

import type { Route } from "./+types/service-runs"

/** The runs of a service, newest first: the skipped ones and the ones that stopped on the way included. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const query = historyQueryOf(new URL(request.url).searchParams)
  const [groups, labels] = await Promise.all([runGroups(db, service.id), destinationLabels(db)])
  const { total, page, choices } = historyCounts(groups, query)
  const runs = await runsOf(db, service.id, { offset: (page - 1) * query.size, limit: query.size }, query)
  return { serviceId: service.id, query, any: groups.length > 0, total, page, choices, runs: runs.map((one) => runLineView(one, labels)) }
}

type History = Route.ComponentProps["loaderData"]

/** The conditions of a query, each with the address of the history without it. */
function conditionsOf(query: HistoryQuery, at: (query: HistoryQuery) => string): Condition[] {
  const without = (over: Partial<HistoryQuery>) => at({ ...query, ...over, page: 1 })
  return [
    ...query.statuses.map((one) => ({ about: "結果", value: RUN_STATUS[one].label, without: without({ statuses: toggled(query.statuses, one) }) })),
    ...query.policies.map((one) => ({ about: "ポリシー", value: one, without: without({ policies: toggled(query.policies, one) }) })),
    ...query.hosts.map((one) => ({ about: "ホスト", value: one, without: without({ hosts: toggled(query.hosts, one) }) })),
  ]
}

function Pane({ query, choices, conditions, clear, ask }: { query: HistoryQuery, choices: History["choices"], conditions: Condition[], clear: string, ask: (query: HistoryQuery) => void }) {
  const go = (over: Partial<HistoryQuery>) => {
    ask({ ...query, ...over, page: 1 })
  }
  return (
    <>
      <Conditions items={conditions} clear={clear} />
      <RefineGroup label="結果">
        {choices.statuses.map(({ name, count }) => (
          <RefineChoice key={name} name="status" value={name} checked={query.statuses.includes(name)} count={count} onChange={() => { go({ statuses: toggled(query.statuses, name) }) }}>
            <RunStatusTag status={name === "stopped" ? "running" : name} stopped={name === "stopped"} />
          </RefineChoice>
        ))}
      </RefineGroup>
      <RefineGroup label="ポリシー">
        {choices.policies.map(({ name, count }) => (
          <RefineChoice key={name} name="policy" value={name} checked={query.policies.includes(name)} count={count} onChange={() => { go({ policies: toggled(query.policies, name) }) }}>{name}</RefineChoice>
        ))}
      </RefineGroup>
      {(choices.hosts.length > 1 || query.hosts.length > 0) && (
        <RefineGroup label="ホスト">
          {choices.hosts.map(({ name, count }) => (
            <RefineChoice key={name} name="host" value={name} checked={query.hosts.includes(name)} count={count} onChange={() => { go({ hosts: toggled(query.hosts, name) }) }}>{name}</RefineChoice>
          ))}
        </RefineGroup>
      )}
    </>
  )
}

export default function ServiceRuns({ loaderData }: Route.ComponentProps) {
  const { serviceId, any, total, page, choices, runs } = loaderData
  const screen = `/services/${serviceId}/runs`
  const at = (asked: HistoryQuery) => historyPath(screen, asked)
  const { shown: query, ask, busy } = useAsked(loaderData.query, { screen, pathOf: at, queryOf: historyQueryOf })
  const conditions = conditionsOf(query, at)
  const pages = <Pager page={page} perPage={query.size} total={total} at={(one) => at({ ...query, page: one })} />

  return (
    <Card>
      <SectionHeading>実行履歴</SectionHeading>
      {any
        ? (
            <div className="mt-3">
              <RefinedList
                pane={<Pane query={query} choices={choices} conditions={conditions} clear={at({ ...PLAIN_HISTORY, size: query.size })} ask={ask} />}
                conditions={conditions.length}
                tools={(
                  <>
                    <Chooser label="表示件数" options={HISTORY_SIZES.map((size) => ({ label: String(size), to: at({ ...query, size, page: 1 }), chosen: size === query.size }))} />
                    {pages}
                  </>
                )}
                pages={pages}
                busy={busy}
              >
                <RunLinesTable caption="実行履歴" serviceId={serviceId} runs={runs} columns="history" />
                {runs.length === 0 && <EmptyNotice>条件に合う実行はありません。</EmptyNotice>}
              </RefinedList>
            </div>
          )
        : <EmptyNotice>まだ実行されていません。</EmptyNotice>}
    </Card>
  )
}
