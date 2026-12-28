import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationName } from "~/destinations/views"
import { formatDuration, formatNumber, formatSize, snapshotInstant } from "~/format"
import { seenService } from "~/services/access.server"
import { elapsedSeconds } from "~/services/run-views"
import { findRun } from "~/services/state.server"
import { RunStatusTag } from "~/services/status-view"
import { Breadcrumb, Card, Dash, Fact, Facts, Instant, Mono, SectionHeading, Soft } from "~/ui"

import type { Route } from "./+types/service-run"

/**
 * One run with everything that the host sent of it. A run of another service
 * and an id that no run has respond alike.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const found = await findRun(db, service.id, params.runId)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  const labels = found.destination === null ? new Map<string, string>() : await destinationLabels(db)
  const { serviceId: _serviceId, startedAt, finishedAt, receivedAt, resultReceivedAt, ...rest } = found
  return {
    serviceId: service.id,
    run: {
      ...rest,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt?.toISOString() ?? null,
      receivedAt: receivedAt.toISOString(),
      resultReceivedAt: resultReceivedAt?.toISOString() ?? null,
    },
    destinationLabel: found.destination === null ? null : labels.get(found.destination) ?? null,
  }
}

function Count({ value, unit = "個" }: { value: number | null, unit?: string }) {
  return value === null ? <Dash /> : <>{`${formatNumber(value)} ${unit}`}</>
}

/** A number of files and their size, as the two were sent together. */
function FilesAndSize({ files, bytes }: { files: number | null, bytes: number | null }) {
  if (files === null || bytes === null) return <Dash />
  return (
    <>
      {formatSize(bytes)}
      <Soft>{` (${formatNumber(files)} 個)`}</Soft>
    </>
  )
}

function SnapshotTime({ name }: { name: string | null }) {
  if (name === null) return <Dash />
  const iso = snapshotInstant(name)
  return iso === null ? <Mono>{name}</Mono> : <Instant iso={iso} />
}

export default function ServiceRun({ loaderData }: Route.ComponentProps) {
  const { serviceId, run, destinationLabel } = loaderData
  const elapsed = elapsedSeconds(run.startedAt, run.finishedAt)
  const counted = run.status === "success" || run.status === "partial"

  return (
    <>
      <Card>
        <div className="flex flex-col gap-3">
          <Breadcrumb items={[{ label: "実行の履歴", to: `/services/${serviceId}/runs` }, { label: "実行の詳細" }]} />
          <div className="flex flex-wrap items-center gap-3">
            <SectionHeading>
              <Instant iso={run.startedAt} />
              {" の実行"}
            </SectionHeading>
            <RunStatusTag status={run.status} stopped={run.stopped} />
          </div>
        </div>
        {run.reason !== null && (
          <pre className="mt-4 overflow-x-auto rounded-button border border-critical-border bg-critical-bg px-3.5 py-2.5 font-mono text-fs-label leading-relaxed whitespace-pre-wrap text-critical-fg">{run.reason}</pre>
        )}
        {run.stopped && <p className="mt-4 text-fs-body-sm text-ink-mid">結果が届く前に、同じホストの同じポリシーの、後の実行が届きました。</p>}
        {run.status === "skipped" && <p className="mt-4 text-fs-body-sm text-ink-mid">同じポリシーの前の実行が終わっていなかったので、何も写しませんでした。</p>}
        <div className="mt-4">
          <Facts>
            <Fact name="ホスト"><Mono>{run.host}</Mono></Fact>
            <Fact name="ポリシー"><Mono>{run.policy}</Mono></Fact>
            <Fact name="保存先">{run.destination === null ? <Dash /> : <DestinationName name={run.destination} label={destinationLabel} />}</Fact>
            <Fact name="始めた時刻"><Instant iso={run.startedAt} /></Fact>
            <Fact name="終わった時刻"><Instant iso={run.finishedAt} /></Fact>
            <Fact name="かかった時間">{elapsed === null ? <Dash /> : formatDuration(elapsed)}</Fact>
            <Fact name="snapshot">{run.snapshot === null ? <Dash /> : <Mono>{run.snapshot}</Mono>}</Fact>
            <Fact name="zuke の version"><Mono>{run.zukeVersion}</Mono></Fact>
            <Fact name="id"><Mono>{run.id}</Mono></Fact>
          </Facts>
        </div>
        {run.afterStoppedRun === true && <p className="mt-3 text-fs-body-sm text-ink-mid">この実行は、途中で止まった実行の後に起動しました。</p>}
      </Card>

      {counted && (
        <>
          <div className="grid grid-cols-2 items-start gap-4">
            <Card>
              <SectionHeading>ファイル</SectionHeading>
              <div className="mt-3">
                <Facts>
                  <Fact name="増えた"><Count value={run.changesNew} /></Fact>
                  <Fact name="変わった"><Count value={run.changesChanged} /></Fact>
                  <Fact name="消えた"><Count value={run.changesRemoved} /></Fact>
                  <Fact name="変わらなかった"><Count value={run.changesUnchanged} /></Fact>
                  <Fact name="保存先に送った"><FilesAndSize files={run.sentFiles} bytes={run.sentBytes} /></Fact>
                </Facts>
              </div>
            </Card>
            <Card>
              <SectionHeading>写せなかったファイル</SectionHeading>
              <div className="mt-3">
                <Facts>
                  <Fact name="読めなかった"><Count value={run.problemsUnreadable} /></Fact>
                  <Fact name="名前が長すぎた"><Count value={run.problemsNameTooLong} /></Fact>
                  <Fact name="保存先に無かった"><Count value={run.problemsMissingAtDestination} /></Fact>
                  <Fact name="読んでいる間に変わり続けた"><Count value={run.problemsChanging} /></Fact>
                </Facts>
              </div>
              <p className="mt-3 text-fs-label leading-relaxed text-ink-soft">変わり続けたファイルは、最後に読めた中身を置いています。上の 3 つのどれかが 1 個以上あると、一部失敗になります。</p>
            </Card>
          </div>
          <Card>
            <SectionHeading>実行の後の保存先</SectionHeading>
            <div className="mt-3">
              <Facts>
                <Fact name="最新の写し"><FilesAndSize files={run.currentFiles} bytes={run.currentBytes} /></Fact>
                <Fact name="過去の時点の内容"><FilesAndSize files={run.historyFiles} bytes={run.historyBytes} /></Fact>
                <Fact name="この実行が足した過去の内容"><FilesAndSize files={run.historyAddedFiles} bytes={run.historyAddedBytes} /></Fact>
                <Fact name="残している時点"><Count value={run.snapshotsCount} /></Fact>
                <Fact name="一番古い時点"><SnapshotTime name={run.snapshotsOldest} /></Fact>
                <Fact name="一番新しい時点"><SnapshotTime name={run.snapshotsNewest} /></Fact>
              </Facts>
            </div>
          </Card>
        </>
      )}
    </>
  )
}
