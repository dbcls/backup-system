import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { seenService } from "~/services/access.server"
import { runLineView } from "~/services/run-lines.server"
import { RunLinesTable } from "~/services/run-views"
import { countRuns, runsOf } from "~/services/state.server"
import { Card, EmptyNotice, pageOf, Pager, SectionHeading } from "~/ui"

import type { Route } from "./+types/service-runs"

/** The runs on one page of the history. */
const PER_PAGE = 50

/** Every run of a service, newest first: the skipped ones and the ones that stopped on the way included. */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const page = pageOf(new URL(request.url))
  const [runs, total, labels] = await Promise.all([
    runsOf(db, service.id, { offset: (page - 1) * PER_PAGE, limit: PER_PAGE }),
    countRuns(db, service.id),
    destinationLabels(db),
  ])
  return { serviceId: service.id, page, perPage: PER_PAGE, total, runs: runs.map((one) => runLineView(one, labels)) }
}

export default function ServiceRuns({ loaderData }: Route.ComponentProps) {
  const { serviceId, page, perPage, total, runs } = loaderData

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SectionHeading>実行の履歴</SectionHeading>
        {total > 0 && <Pager page={page} perPage={perPage} total={total} />}
      </div>
      <div className="mt-3">
        {runs.length === 0
          ? <EmptyNotice>{total === 0 ? "実行の結果は、まだ届いていません。" : "このページに表示する実行はありません。"}</EmptyNotice>
          : <RunLinesTable caption="実行の履歴" serviceId={serviceId} runs={runs} columns="history" />}
      </div>
    </Card>
  )
}
