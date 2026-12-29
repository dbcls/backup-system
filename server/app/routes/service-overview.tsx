import { Link } from "react-router"

import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationName } from "~/destinations/views"
import type { ActualChange } from "~/estimate/actual"
import { actualChanges } from "~/estimate/actual.server"
import { durationSeconds, formatDuration, formatNumber, formatSize, snapshotInstant } from "~/format"
import { type PairEstimate, pairEstimates } from "~/plan/overview.server"
import { seenService } from "~/services/access.server"
import { runLineView } from "~/services/run-lines.server"
import { RunLinesTable } from "~/services/run-views"
import { runsOf, summariesOf } from "~/services/state.server"
import type { PolicyRow } from "~/services/status"
import { RunStatusTag } from "~/services/status-view"
import { Callout, Card, Dash, EmptyNotice, Icon, Instant, Mono, SectionHeading, Soft, Table, Tag, Td, TextLink, Th, Tr } from "~/ui"

import type { Route } from "./+types/service-overview"

/** The runs that the overview lists. The history has them all. */
const RUNS_SHOWN = 10

function policyView(row: PolicyRow, labels: Map<string, string>, estimates: PairEstimate[], actual: ActualChange[]) {
  // A policy that the plan does not have, or that copies no directory of the host, has no estimate.
  const estimate = estimates.find((one) => one.host === row.host && one.policy === row.policy)
  return {
    host: row.host,
    policy: row.policy,
    inConfig: row.inConfig,
    every: row.every,
    keepSnapshots: row.keepSnapshots,
    destination: row.destination === null ? null : { name: row.destination, label: labels.get(row.destination) ?? null },
    running: row.running === null ? null : { id: row.running.id },
    finished: row.finished === null ? null : { id: row.finished.id, status: row.finished.status, reason: row.finished.reason },
    restorableAt: row.restorableAt?.toISOString() ?? null,
    snapshots: row.sized === null || row.sized.snapshotsCount === null
      ? null
      : { count: row.sized.snapshotsCount, oldest: row.sized.snapshotsOldest, newest: row.sized.snapshotsNewest },
    totalBytes: row.sized === null ? null : row.sized.currentBytes + row.sized.historyBytes,
    dailyBytes: actual.find((one) => one.host === row.host && one.policy === row.policy)?.dailyBytes ?? null,
    estimate: estimate === undefined ? null : { totalBytes: estimate.totalBytes, dailyBytes: estimate.dailyBytes, partial: estimate.partial },
  }
}

/**
 * What an administrator and an owner look at every day: the state of each
 * policy, the newest runs, and who the owners are. The screen changes
 * nothing.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const [summaries, runs, labels, estimates, actual] = await Promise.all([
    summariesOf(db, [service]),
    runsOf(db, service.id, { offset: 0, limit: RUNS_SHOWN }),
    destinationLabels(db),
    pairEstimates(db, service.id),
    actualChanges(db, service.id),
  ])
  const summary = summaries.get(service.id)
  return {
    service: { id: service.id, backup: service.backup, mine: service.mine },
    policies: (summary?.rows ?? []).map((row) => policyView(row, labels, estimates, actual)),
    runs: runs.map((one) => runLineView(one, labels)),
    owners: service.owners.map((owner) => ({ accountName: owner.accountName, signedIn: owner.signedIn })),
  }
}

/** The interval of a policy as the configuration file writes it (`1d`), in words. A text that is no duration is shown as it is. */
function Every({ text }: { text: string | null }) {
  if (text === null) return <Dash />
  const seconds = durationSeconds(text)
  return seconds === null ? <Mono>{text}</Mono> : <>{formatDuration(seconds)}</>
}

/** How many snapshots a policy keeps, and for how long: the interval times the number. */
function Kept({ every, keep }: { every: string | null, keep: number | null }) {
  if (keep === null) return <Dash />
  const seconds = every === null ? null : durationSeconds(every)
  return (
    <>
      {`${formatNumber(keep)} 個`}
      {seconds !== null && <Soft>{` (${formatDuration(seconds * keep)})`}</Soft>}
    </>
  )
}

function SnapshotTime({ name }: { name: string | null }) {
  const iso = name === null ? null : snapshotInstant(name)
  return iso === null ? <Mono>{name ?? "–"}</Mono> : <Instant iso={iso} />
}

/**
 * The estimate of the plan under a value that the runs measured. A measured
 * value over it is said to be over it: the estimate is on the high side, so
 * the plan no longer says what the policy holds.
 */
function Estimated({ bytes, measured, partial }: { bytes: number, measured: number | null, partial: boolean }) {
  return (
    <span className="mt-0.5 block text-fs-label text-ink-soft">
      {`見積もり ${formatSize(Math.round(bytes))}`}
      {/* The notes are sentences: they wrap, and do not make the column of the numbers as wide as they are. */}
      {partial && <span className="ml-auto block w-28 whitespace-normal">scan の結果に無い directory を除く</span>}
      {!partial && measured !== null && measured > bytes && (
        <span className="mt-0.5 flex items-center justify-end gap-1 text-critical-fg">
          <Icon name="triangle-alert" />
          超えている
        </span>
      )}
    </span>
  )
}

export default function ServiceOverview({ loaderData }: Route.ComponentProps) {
  const { service, policies, runs, owners } = loaderData
  const under = `/services/${service.id}`

  return (
    <>
      {!service.backup && <Callout>このサービスは、backup しないサービスとして登録されています。</Callout>}

      {service.backup && policies.length === 0 && (
        <Callout>
          実行の結果は、まだ届いていません。
          {service.mine && (
            <>
              <TextLink to={`${under}/setup`}>ホストへの導入</TextLink>
              の手順で、ホストに zuke を導入します。
            </>
          )}
        </Callout>
      )}

      {policies.length > 0 && (
        <Card>
          <SectionHeading>ポリシーごとの状況</SectionHeading>
          <div className="mt-3">
            <Table caption="ポリシーごとの状況">
              <thead>
                <tr>
                  <Th>ホスト</Th>
                  <Th>ポリシー</Th>
                  <Th>写す間隔</Th>
                  <Th>残す数</Th>
                  <Th>保存先</Th>
                  <Th>最後の結果</Th>
                  <Th>最後に成功した時刻</Th>
                  <Th>残している時点</Th>
                  <Th align="right">合計の大きさ</Th>
                  <Th align="right">1 日に変わる量</Th>
                </tr>
              </thead>
              <tbody>
                {policies.map((one) => (
                  <Tr key={`${one.host}\n${one.policy}`}>
                    <Td nowrap><Mono>{one.host}</Mono></Td>
                    <Td nowrap>
                      <span className="flex flex-col items-start gap-1">
                        <Mono>{one.policy}</Mono>
                        {!one.inConfig && <Tag>実行の設定に無い</Tag>}
                      </span>
                    </Td>
                    <Td nowrap><Every text={one.every} /></Td>
                    <Td nowrap><Kept every={one.every} keep={one.keepSnapshots} /></Td>
                    <Td>{one.destination === null ? <Dash /> : <DestinationName name={one.destination.name} label={one.destination.label} />}</Td>
                    <Td>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {one.finished !== null && (
                          <Link to={`${under}/runs/${one.finished.id}`} className="rounded-tag">
                            <RunStatusTag status={one.finished.status} />
                          </Link>
                        )}
                        {one.running !== null && (
                          <Link to={`${under}/runs/${one.running.id}`} className="rounded-tag">
                            <RunStatusTag status="running" />
                          </Link>
                        )}
                        {one.finished === null && one.running === null && <Dash />}
                      </span>
                      {one.finished?.reason != null && (
                        <span className="mt-1 line-clamp-2 block text-fs-label break-all text-ink-soft">{one.finished.reason}</span>
                      )}
                    </Td>
                    <Td nowrap><Instant iso={one.restorableAt} /></Td>
                    <Td nowrap>
                      {one.snapshots === null
                        ? <Dash />
                        : (
                            <>
                              {`${formatNumber(one.snapshots.count)} 個`}
                              {/* On two lines: the table has ten columns, and the two times on one line make it wider than the card. */}
                              <span className="mt-0.5 block text-ink-soft">
                                <SnapshotTime name={one.snapshots.oldest} />
                                {" 〜"}
                              </span>
                              <span className="block text-ink-soft"><SnapshotTime name={one.snapshots.newest} /></span>
                            </>
                          )}
                    </Td>
                    <Td align="right">
                      {one.totalBytes === null ? <Dash /> : formatSize(one.totalBytes)}
                      {one.estimate !== null && <Estimated bytes={one.estimate.totalBytes} measured={one.totalBytes} partial={one.estimate.partial} />}
                    </Td>
                    <Td align="right">
                      {one.dailyBytes === null ? <Dash /> : formatSize(Math.round(one.dailyBytes))}
                      {one.estimate !== null && <Estimated bytes={one.estimate.dailyBytes} measured={one.dailyBytes} partial={one.estimate.partial} />}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-3 items-start gap-4">
        {service.backup && (
          <div className="col-span-2">
            <Card>
              <div className="flex items-center justify-between gap-4">
                <SectionHeading>直近の実行</SectionHeading>
                {runs.length > 0 && <span className="text-fs-body-sm"><TextLink to={`${under}/runs`}>全ての実行を見る</TextLink></span>}
              </div>
              <div className="mt-3">
                {runs.length === 0
                  ? <EmptyNotice>実行の結果は、まだ届いていません。</EmptyNotice>
                  : <RunLinesTable caption="直近の実行" serviceId={service.id} runs={runs} columns="recent" />}
              </div>
            </Card>
          </div>
        )}
        <Card>
          <SectionHeading>担当者</SectionHeading>
          <ul className="mt-3">
            {owners.map((owner) => (
              <li key={owner.accountName} className="flex flex-wrap items-center gap-2 border-b border-brand-soft py-2 text-fs-body-sm last:border-b-0">
                <Mono>{owner.accountName}</Mono>
                {!owner.signedIn && <Tag>まだログインしていません</Tag>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  )
}
