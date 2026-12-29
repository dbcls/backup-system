import type { ReactNode } from "react"
import { Link } from "react-router"

import type { Executor } from "~/db/client.server"

import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationName } from "~/destinations/views"
import type { ActualChange } from "~/estimate/actual"
import { actualChanges } from "~/estimate/actual.server"
import { durationSeconds, formatDay, formatDuration, formatNumber, formatSignedSize, formatSize, snapshotInstant } from "~/format"
import { type PairEstimate, planOverview } from "~/plan/overview.server"
import { seenService } from "~/services/access.server"
import { runLineView } from "~/services/run-lines.server"
import { RunLinesTable } from "~/services/run-views"
import { lateRunOf, linksOf } from "~/services/services.server"
import { sizeLines } from "~/services/size-lines"
import { dailyGrowth, dailySizes, dayOf, dayText, GROWTH_DAYS, SIZE_PERIODS, type SizePeriod, sizePeriodOf, startOfDay } from "~/services/sizes"
import { pairGrowths, sizePoints } from "~/services/sizes.server"
import { runsOf, summariesOf } from "~/services/state.server"
import type { PolicyRow } from "~/services/status"
import { RunStatusTag } from "~/services/status-view"
import { Callout, Card, cn, Dash, EmptyNotice, ExternalLink, Icon, Instant, LineChart, Mono, SectionHeading, sizeScale, Soft, Table, Tag, Td, TextLink, Th, Tr } from "~/ui"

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
 * The sizes of the service over the days of the period that ends today, as
 * the lines of the figure. Null when no run said a size by then.
 */
async function sizesOf(db: Executor, serviceId: string, period: SizePeriod, planned: Parameters<typeof sizeLines>[1], now: Date) {
  const today = dayOf(now)
  const firstDay = today - period + 1
  const sizes = dailySizes(await sizePoints(db, serviceId, startOfDay(firstDay)), today, period)
  if (sizes.total.every((bytes) => bytes === null)) return null
  const lines = sizeLines(sizes, planned)
  const most = Math.max(0, ...lines.flatMap((line) => line.values.flatMap((bytes) => bytes ?? [])))
  return {
    days: sizes.total.map((_, index) => formatDay(dayText(firstDay + index))),
    lines,
    scale: sizeScale(most),
  }
}

/**
 * What an administrator and an owner look at every day: the state of each
 * policy, how the sizes went, the newest runs, the links, and who the owners
 * are. The screen changes nothing.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const now = new Date()
  const period = sizePeriodOf(new URL(request.url).searchParams.get("days"))
  const [summaries, runs, labels, plan, actual, growths, links, late] = await Promise.all([
    summariesOf(db, [service]),
    runsOf(db, service.id, { offset: 0, limit: RUNS_SHOWN }),
    destinationLabels(db),
    planOverview(db, service.id),
    actualChanges(db, service.id, now),
    pairGrowths(db, [service.id], now),
    linksOf(db, service.id),
    service.endedAt === null ? null : lateRunOf(db, service.id),
  ])
  const summary = summaries.get(service.id)
  return {
    service: { id: service.id, backup: service.backup, mine: service.mine },
    policies: (summary?.rows ?? []).map((row) => policyView(row, labels, plan.estimates, actual)),
    sizes: {
      period,
      totalBytes: summary?.totalBytes ?? null,
      growthBytes: dailyGrowth(growths.get(service.id) ?? [], now),
      figure: await sizesOf(db, service.id, period, plan.pairs, now),
    },
    runs: runs.map((one) => runLineView(one, labels)),
    late: late === null ? null : { host: late.host, startedAt: late.startedAt.toISOString() },
    links,
    owners: service.owners.map((owner) => ({ accountName: owner.accountName, signedIn: owner.signedIn })),
  }
}

const PERIOD_LABEL: Record<SizePeriod, string> = { 30: "30 日", 90: "90 日", 365: "1 年" }

/** The periods of the figure, as links: the address says which one is shown. */
function Periods({ shown }: { shown: SizePeriod }) {
  return (
    <nav aria-label="図の期間" className="flex gap-1">
      {SIZE_PERIODS.map((days) => (
        <Link
          key={days}
          to={`?days=${days}`}
          replace
          preventScrollReset
          aria-current={days === shown ? "true" : undefined}
          className={cn(
            "inline-flex h-6 items-center rounded-button border px-2.5 text-fs-label leading-none whitespace-nowrap",
            days === shown ? "border-brand bg-brand-soft font-semibold text-brand-deep" : "border-border-soft bg-surface font-medium text-ink-mid hover:bg-brand-soft hover:text-ink",
          )}
        >
          {PERIOD_LABEL[days]}
        </Link>
      ))}
    </nav>
  )
}

/** A number of the service over its figure, with what it is. */
function Figure({ name, children }: { name: string, children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-fs-label text-ink-soft">{name}</dt>
      <dd className="text-fs-h2 leading-tight font-bold text-ink">{children}</dd>
    </div>
  )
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
  const { service, policies, sizes, runs, late, links, owners } = loaderData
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

      {sizes.figure !== null && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <SectionHeading>合計の大きさの移り変わり</SectionHeading>
            <Periods shown={sizes.period} />
          </div>
          <dl className="mt-3 flex flex-wrap gap-x-10 gap-y-2">
            <Figure name="合計の大きさ">{sizes.totalBytes === null ? <Dash /> : formatSize(sizes.totalBytes)}</Figure>
            <Figure name={`1 日に増える量 (直近 ${GROWTH_DAYS} 日)`}>{sizes.growthBytes === null ? <Dash /> : formatSignedSize(sizes.growthBytes)}</Figure>
          </dl>
          <div className="mt-3">
            <LineChart
              label={`合計の大きさの移り変わり (直近 ${PERIOD_LABEL[sizes.period]})`}
              positions={sizes.figure.days}
              positionName="日"
              lines={sizes.figure.lines}
              top={sizes.figure.scale.top}
              ticks={sizes.figure.scale.ticks}
              format={formatSize}
            />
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
              {late !== null && (
                <div className="mt-3">
                  <Callout tone="warn">
                    {"サービスを終了にした後に、実行が届いています (最後は、ホスト "}
                    <Mono>{late.host}</Mono>
                    {" が "}
                    <Instant iso={late.startedAt} />
                    {" に始めた実行)。ホストの crontab に zuke の行が残っているときは、消してください。"}
                  </Callout>
                </div>
              )}
              <div className="mt-3">
                {runs.length === 0
                  ? <EmptyNotice>実行の結果は、まだ届いていません。</EmptyNotice>
                  : <RunLinesTable caption="直近の実行" serviceId={service.id} runs={runs} columns="recent" />}
              </div>
            </Card>
          </div>
        )}
        <div className="flex flex-col gap-4">
          <Card>
            <SectionHeading>関連リンク</SectionHeading>
            {links.length === 0
              ? (
                  <EmptyNotice>
                    関連リンクは、まだありません。
                    {service.mine && (
                      <>
                        <TextLink to={`${under}/settings`}>設定</TextLink>
                        で書きます。
                      </>
                    )}
                  </EmptyNotice>
                )
              : (
                  <ul className="mt-3">
                    {links.map((link, index) => (
                      // An owner can save the same link twice: the place tells the two apart.
                      <li key={`${index}\n${link.name}\n${link.url}`} className="flex flex-col gap-0.5 border-b border-brand-soft py-2 text-fs-body-sm last:border-b-0">
                        <span className="font-semibold"><ExternalLink href={link.url}>{link.name}</ExternalLink></span>
                        <span className="text-fs-label break-all text-ink-soft"><Mono>{link.url}</Mono></span>
                      </li>
                    ))}
                  </ul>
                )}
          </Card>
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
      </div>
    </>
  )
}
