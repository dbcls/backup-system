import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationName } from "~/destinations/views"
import { formatDuration, formatNumber, formatSize, snapshotInstant } from "~/format"
import { seenService } from "~/services/access.server"
import { elapsedSeconds } from "~/services/run-views"
import { findRun } from "~/services/state.server"
import { RunStatusTag } from "~/services/status-view"
import { ArrowLink, Callout, Card, Dash, Fact, Facts, Instant, Mono, SectionHeading, Soft } from "~/ui"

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

/** The times that can be restored, from the oldest snapshot to the newest. */
function Restorable({ oldest, newest }: { oldest: string | null, newest: string | null }) {
  if (oldest === null || newest === null) return <Dash />
  const time = (name: string) => {
    const iso = snapshotInstant(name)
    return iso === null ? <Mono>{name}</Mono> : <Instant iso={iso} />
  }
  return (
    <>
      <span className="block">
        {time(oldest)}
        {" 〜"}
      </span>
      <span className="block">{time(newest)}</span>
    </>
  )
}

export default function ServiceRun({ loaderData }: Route.ComponentProps) {
  const { serviceId, run, destinationLabel } = loaderData
  const elapsed = elapsedSeconds(run.startedAt, run.finishedAt)
  const failed = (run.problemsUnreadable ?? 0) + (run.problemsNameTooLong ?? 0) + (run.problemsMissingAtDestination ?? 0)
  const counted = run.status === "success" || run.status === "partial"

  return (
    <>
      <Card>
        <ArrowLink back to={`/services/${serviceId}/runs`}>実行履歴</ArrowLink>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <SectionHeading>
            <Instant iso={run.startedAt} />
            {" の実行"}
          </SectionHeading>
          <RunStatusTag status={run.status} stopped={run.stopped} />
        </div>
        {run.reason !== null && (
          <pre className="mt-4 overflow-x-auto rounded-button bg-critical-bg px-3.5 py-2.5 font-mono text-fs-label leading-relaxed whitespace-pre-wrap text-critical-fg">{run.reason}</pre>
        )}
        {failed > 0 && run.reason === null && (
          <div className="mt-4"><Callout tone="warn">{`コピーできなかったファイルが ${formatNumber(failed)} 個あります。`}</Callout></div>
        )}
        {run.stopped && <p className="mt-4 text-fs-body-sm text-ink-mid">結果が届かないまま、次の実行が始まりました。</p>}
        {run.status === "skipped" && <p className="mt-4 text-fs-body-sm text-ink-mid">前の実行が終わっていなかったため、コピーしませんでした。</p>}
        <div className="mt-4 grid grid-cols-2 gap-x-10">
          <Facts>
            <Fact name="ポリシー">{run.policy}</Fact>
            <Fact name="ホスト">{run.host}</Fact>
            <Fact name="保存先">{run.destination === null ? <Dash /> : <DestinationName name={run.destination} label={destinationLabel} />}</Fact>
            <Fact name="snapshot">{run.snapshot === null ? <Dash /> : <Mono>{run.snapshot}</Mono>}</Fact>
          </Facts>
          <Facts>
            <Fact name="開始"><Instant iso={run.startedAt} /></Fact>
            <Fact name="終了"><Instant iso={run.finishedAt} /></Fact>
            <Fact name="所要時間">{elapsed === null ? <Dash /> : formatDuration(elapsed)}</Fact>
            <Fact name="zuke version"><Mono>{run.zukeVersion}</Mono></Fact>
          </Facts>
        </div>
        {run.afterStoppedRun === true && <p className="mt-3 text-fs-body-sm text-ink-mid">前の実行が途中で止まった後の、最初の実行です。</p>}
        <p className="mt-3 text-fs-label text-ink-soft">
          {"実行 ID: "}
          <Mono>{run.id}</Mono>
        </p>
      </Card>

      {counted && (
        <div className="grid grid-cols-3 items-stretch gap-4">
          <Card>
            <SectionHeading>ファイル</SectionHeading>
            <div className="mt-3">
              <Facts>
                <Fact name="追加"><Count value={run.changesNew} /></Fact>
                <Fact name="変更"><Count value={run.changesChanged} /></Fact>
                <Fact name="削除"><Count value={run.changesRemoved} /></Fact>
                <Fact name="変更なし"><Count value={run.changesUnchanged} /></Fact>
                <Fact name="コピーした量"><FilesAndSize files={run.sentFiles} bytes={run.sentBytes} /></Fact>
              </Facts>
            </div>
          </Card>
          <Card>
            <SectionHeading>問題のあったファイル</SectionHeading>
            <div className="mt-3">
              <Facts>
                <Fact name="読み取り不可"><Count value={run.problemsUnreadable} /></Fact>
                <Fact name="名前が長すぎる"><Count value={run.problemsNameTooLong} /></Fact>
                <Fact name="保存先に無い"><Count value={run.problemsMissingAtDestination} /></Fact>
                <Fact name="読み取り中に変化"><Count value={run.problemsChanging} /></Fact>
              </Facts>
            </div>
            {(run.problemsChanging ?? 0) > 0 && <p className="mt-2 text-fs-label leading-relaxed text-ink-soft">読み取り中に変化したファイルは、最後に読めた内容をコピーしています。</p>}
          </Card>
          <Card>
            <SectionHeading>実行後の保存先</SectionHeading>
            <div className="mt-3">
              <Facts>
                <Fact name="最新のコピー"><FilesAndSize files={run.currentFiles} bytes={run.currentBytes} /></Fact>
                <Fact name="過去の世代"><FilesAndSize files={run.historyFiles} bytes={run.historyBytes} /></Fact>
                <Fact name="今回増えた分"><FilesAndSize files={run.historyAddedFiles} bytes={run.historyAddedBytes} /></Fact>
                <Fact name="保持数">{run.snapshotsCount === null ? <Dash /> : `${formatNumber(run.snapshotsCount)} 世代`}</Fact>
                <Fact name="復元できる期間"><Restorable oldest={run.snapshotsOldest} newest={run.snapshotsNewest} /></Fact>
              </Facts>
            </div>
          </Card>
        </div>
      )}
    </>
  )
}
