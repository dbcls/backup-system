import { Fragment } from "react"
import { Link } from "react-router"

import type { Executor } from "~/db/client.server"

import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationName } from "~/destinations/views"
import { durationSeconds, formatDay, formatDays, formatInterval, formatNumber, formatSignedSize, formatSize, snapshotInstant } from "~/format"
import { type PairEstimate, planOverview } from "~/plan/overview.server"
import { seenService } from "~/services/access.server"
import { runLineView } from "~/services/run-lines.server"
import { problemOf, RunLinesTable } from "~/services/run-views"
import { lateRunOf, linksOf } from "~/services/services.server"
import { type PlannedPair, sizeLines } from "~/services/size-lines"
import { dailyGrowth, dailySizes, dayOf, dayText, GROWTH_DAYS, SIZE_PERIODS, type SizePeriod, sizePeriodOf, startOfDay } from "~/services/sizes"
import { pairGrowths, sizePoints } from "~/services/sizes.server"
import { failedFilesOf, runsOf, summariesOf } from "~/services/state.server"
import type { PolicyRow } from "~/services/status"
import { RunStatusTag } from "~/services/status-view"
import { ArrowLink, ButtonLink, Callout, Card, cn, ExternalLink, Instant, LineChart, Mono, NoteRow, SectionHeading, type Series, sizeScale, Swatch, Table, Tag, Td, Th, Tr } from "~/ui"

import type { Route } from "./+types/service-overview"

/** The runs that the overview lists. The history has them all. */
const RUNS_SHOWN = 5

interface Known {
  labels: Map<string, string>
  estimates: PairEstimate[]
  planned: PlannedPair[]
  /** How many files each run could not copy, by its id. */
  failedFiles: Map<string, number>
}

function policyView(row: PolicyRow, { labels, estimates, planned, failedFiles }: Known) {
  const series: Series = planned.find((one) => one.host === row.host && one.policy === row.policy)?.slot ?? "left"
  // A policy that the plan does not have, or that copies no directory of the host, has no estimate.
  const estimate = estimates.find((one) => one.host === row.host && one.policy === row.policy)
  const totalBytes = row.sized === null ? null : row.sized.currentBytes + row.sized.historyBytes
  return {
    host: row.host,
    policy: row.policy,
    /** The color that the policy has in the figure of the sizes. */
    series,
    inConfig: row.inConfig,
    every: row.every,
    keepSnapshots: row.keepSnapshots,
    destination: row.destination === null ? null : { name: row.destination, label: labels.get(row.destination) ?? null },
    running: row.running === null ? null : { id: row.running.id },
    finished: row.finished === null ? null : { id: row.finished.id, status: row.finished.status, problem: problemOf(row.finished.reason, failedFiles.get(row.finished.id) ?? null) },
    restorableAt: row.restorableAt?.toISOString() ?? null,
    snapshots: row.sized?.snapshotsCount == null ? null : { oldest: row.sized.snapshotsOldest, newest: row.sized.snapshotsNewest },
    totalBytes,
    // An estimate that leaves a directory out is lower than what the policy copies, and says nothing here.
    overEstimate: estimate !== undefined && !estimate.partial && totalBytes !== null && totalBytes > estimate.totalBytes ? estimate.totalBytes : null,
  }
}

/** The policies of the plan come first, in the order that the screen of the policies has them. */
function inPlanOrder(rows: PolicyRow[], planned: PlannedPair[]): PolicyRow[] {
  const place = (row: PolicyRow) => {
    const found = planned.findIndex((one) => one.host === row.host && one.policy === row.policy)
    return found === -1 ? planned.length : found
  }
  return [...rows].sort((a, b) => place(a) - place(b))
}

/**
 * The sizes of the service over the days of the period that ends today, as
 * the lines of the figure. Null when no run said a size by then.
 */
async function sizesOf(db: Executor, serviceId: string, period: SizePeriod, planned: PlannedPair[], now: Date) {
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
  const [summaries, runs, labels, plan, growths, links, late] = await Promise.all([
    summariesOf(db, [service]),
    runsOf(db, service.id, { offset: 0, limit: RUNS_SHOWN }),
    destinationLabels(db),
    planOverview(db, service.id),
    pairGrowths(db, [service.id], now),
    linksOf(db, service.id),
    service.endedAt === null ? null : lateRunOf(db, service.id),
  ])
  const summary = summaries.get(service.id)
  const failedFiles = await failedFilesOf(db, (summary?.rows ?? []).flatMap((row) => row.finished?.status === "partial" ? [row.finished.id] : []))
  return {
    now: now.toISOString(),
    service: { id: service.id, backup: service.backup, mine: service.mine },
    policies: inPlanOrder(summary?.rows ?? [], plan.pairs).map((row) => policyView(row, { labels, estimates: plan.estimates, planned: plan.pairs, failedFiles })),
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

/** How often a policy runs, and how many snapshots it keeps: `毎日 / 30 世代`. An interval that is no duration is shown as the host wrote it. */
function Rhythm({ every, keep }: { every: string | null, keep: number | null }) {
  const seconds = every === null ? null : durationSeconds(every)
  return (
    <>
      {seconds === null ? every !== null && <Mono>{every}</Mono> : formatInterval(seconds)}
      {every !== null && keep !== null && " / "}
      {keep !== null && `${formatNumber(keep)} 世代`}
    </>
  )
}

/** The days that a policy can restore, from its oldest snapshot to its newest. A name that says no time is shown as it is. */
function Restorable({ oldest, newest, now }: { oldest: string | null, newest: string | null, now: string }) {
  if (oldest === null || newest === null) return null
  const [first, last] = [snapshotInstant(oldest), snapshotInstant(newest)]
  return first === null || last === null ? <Mono>{`${oldest} 〜 ${newest}`}</Mono> : <span className="tabular-nums">{formatDays(first, last, now)}</span>
}

type Overview = Route.ComponentProps["loaderData"]

const COLUMNS = 8

/** The state of each pair of a host and a policy. What went wrong is under its row. */
function Policies({ policies, under, now, colored }: { policies: Overview["policies"], under: string, now: string, colored: boolean }) {
  return (
    <Card>
      <SectionHeading>ポリシー</SectionHeading>
      <div className="mt-3.5">
        <Table caption="ポリシー">
          <thead>
            <tr>
              <Th>ポリシー</Th>
              <Th>ホスト</Th>
              <Th>最後の結果</Th>
              <Th>最終成功</Th>
              <Th>頻度 / 保持数</Th>
              <Th>保存先</Th>
              <Th>復元できる期間</Th>
              <Th align="right">サイズ</Th>
            </tr>
          </thead>
          <tbody>
            {policies.map((one) => {
              const problem = one.finished?.problem ?? null
              return (
                <Fragment key={`${one.host}\n${one.policy}`}>
                  <Tr joined={problem !== null || one.overEstimate !== null}>
                    <Td>
                      <span className="flex min-h-5.5 flex-wrap items-center gap-1.5 font-semibold">
                        {colored && <Swatch series={one.series} />}
                        <span className="text-trim-cap">{one.policy}</span>
                        {!one.inConfig && <Tag>現在の設定に無い</Tag>}
                      </span>
                    </Td>
                    <Td nowrap>{one.host}</Td>
                    <Td nowrap>
                      <span className="flex items-center gap-1.5">
                        {one.finished !== null && (
                          <Link to={`${under}/runs/${one.finished.id}`} className="rounded-tag"><RunStatusTag status={one.finished.status} /></Link>
                        )}
                        {one.running !== null && (
                          <Link to={`${under}/runs/${one.running.id}`} className="rounded-tag"><RunStatusTag status="running" /></Link>
                        )}
                      </span>
                    </Td>
                    <Td nowrap>{one.restorableAt !== null && <Instant iso={one.restorableAt} />}</Td>
                    <Td nowrap><Rhythm every={one.every} keep={one.keepSnapshots} /></Td>
                    <Td>{one.destination !== null && <DestinationName name={one.destination.name} label={one.destination.label} />}</Td>
                    <Td nowrap>{one.snapshots !== null && <Restorable oldest={one.snapshots.oldest} newest={one.snapshots.newest} now={now} />}</Td>
                    <Td align="right">{one.totalBytes !== null && formatSize(one.totalBytes)}</Td>
                  </Tr>
                  {problem !== null && <NoteRow span={COLUMNS} tone={one.finished?.status === "partial" ? "warn" : "critical"} joined={one.overEstimate !== null}>{problem}</NoteRow>}
                  {one.overEstimate !== null && <NoteRow span={COLUMNS} tone="warn">{`サイズが、見積もりの ${formatSize(Math.round(one.overEstimate))} を超えています。`}</NoteRow>}
                </Fragment>
              )
            })}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

function Trend({ sizes }: { sizes: Overview["sizes"] }) {
  if (sizes.figure === null) return null
  const total = sizes.totalBytes === null ? [] : [`合計 ${formatSize(sizes.totalBytes)}`]
  const growth = sizes.growthBytes === null ? [] : [`直近 ${GROWTH_DAYS} 日で ${formatSignedSize(sizes.growthBytes)}/日`]
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
          <SectionHeading>サイズの推移</SectionHeading>
          <span className="text-fs-body-sm text-ink-soft">{[...total, ...growth].join("、")}</span>
        </div>
        <Periods shown={sizes.period} />
      </div>
      <div className="mt-3">
        <LineChart
          label={`サイズの推移 (直近 ${PERIOD_LABEL[sizes.period]})`}
          positions={sizes.figure.days}
          // A period of a year or more has the same day twice.
          onAxis={sizes.period < 365 ? (day) => day.slice(5) : undefined}
          positionName="日"
          lines={sizes.figure.lines}
          top={sizes.figure.scale.top}
          ticks={sizes.figure.scale.ticks}
          format={formatSize}
        />
      </div>
    </Card>
  )
}

const ITEM = "flex flex-wrap items-center gap-2 border-b border-brand-soft py-2 first:pt-0 last:border-b-0 last:pb-0"

function Links({ links, settings }: { links: Overview["links"], settings: string | null }) {
  return (
    <section>
      <SectionHeading>関連リンク</SectionHeading>
      {links.length > 0 && (
        <ul className="mt-3 text-fs-body-sm">
          {/* An owner can save the same link twice: the place tells the two apart. */}
          {links.map((link, index) => <li key={`${index}\n${link.name}\n${link.url}`} className={ITEM}><ExternalLink href={link.url}>{link.name}</ExternalLink></li>)}
        </ul>
      )}
      {links.length === 0 && (
        <div className="mt-3 text-fs-body-sm text-ink-soft">{settings === null ? "なし" : <ButtonLink to={settings} icon="plus">リンクを追加</ButtonLink>}</div>
      )}
    </section>
  )
}

function Owners({ owners }: { owners: Overview["owners"] }) {
  return (
    <section>
      <SectionHeading>担当者</SectionHeading>
      <ul className="mt-3 text-fs-body-sm">
        {owners.map((owner) => (
          <li key={owner.accountName} className={ITEM}>
            {owner.accountName}
            {!owner.signedIn && <Tag>未ログイン</Tag>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function RecentRuns({ serviceId, under, runs, late }: { serviceId: string, under: string, runs: Overview["runs"], late: Overview["late"] }) {
  return (
    <Card>
      <div className="flex items-center justify-between gap-4">
        <SectionHeading>直近の実行</SectionHeading>
        <ArrowLink to={`${under}/runs`}>実行履歴</ArrowLink>
      </div>
      {late !== null && (
        <div className="mt-3.5">
          <Callout tone="warn">
            {`終了後も、ホスト ${late.host} で実行されています (最後は `}
            <Instant iso={late.startedAt} />
            )。crontab に zuke の行が残っていないか、確認してください。
          </Callout>
        </div>
      )}
      <div className="mt-3.5"><RunLinesTable caption="直近の実行" serviceId={serviceId} runs={runs} columns="recent" /></div>
    </Card>
  )
}

export default function ServiceOverview({ loaderData }: Route.ComponentProps) {
  const { service, policies, sizes, runs, late, links, owners, now } = loaderData
  const under = `/services/${service.id}`
  const settings = service.mine ? `${under}/settings` : null
  // A figure of one line has no color to look up.
  const colored = (sizes.figure?.lines.length ?? 0) > 1

  return (
    <>
      {service.backup && policies.length === 0 && (
        <Card>
          <div className="flex flex-col items-start gap-3">
            <p className="text-fs-body-sm text-ink-mid">まだ実行されていません。</p>
            {service.mine && <ButtonLink to={`${under}/setup`} kind="primary" size="md" icon="arrow-right">導入の手順へ進む</ButtonLink>}
          </div>
        </Card>
      )}

      {policies.length > 0 && <Policies policies={policies} under={under} now={now} colored={colored} />}

      {sizes.figure === null
        ? (
            <Card>
              <div className="grid grid-cols-2 items-start gap-6">
                <Links links={links} settings={settings} />
                <Owners owners={owners} />
              </div>
            </Card>
          )
        : (
            <div className="grid items-stretch gap-4 lg:grid-cols-aside">
              <Trend sizes={sizes} />
              <Card>
                <div className="flex flex-col gap-6">
                  <Links links={links} settings={settings} />
                  <Owners owners={owners} />
                </div>
              </Card>
            </div>
          )}

      {runs.length > 0 && <RecentRuns serviceId={service.id} under={under} runs={runs} late={late} />}
    </>
  )
}
