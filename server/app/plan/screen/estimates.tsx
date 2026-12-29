import type { ReactNode } from "react"

import { PriceNote } from "~/destinations/views"
import type { DestinationEstimate, PlanEstimate } from "~/estimate/plan-estimate"
import { totalBytes } from "~/estimate/usage"
import { formatYen } from "~/format"
import { cn, type MeterPart, PartsMeter, type Series, StatusTag, Swatch, Tag, TextLink } from "~/ui"

import type { PlanDestination } from "../screen-data"
import { sizeText } from "./tree"

function yen(value: number): string {
  return `${formatYen(value)} 円`
}

interface LineProps {
  label: ReactNode
  /** The square of the color of the part that the line names. */
  series?: Series
  /** A line that says what the line above it is made of. */
  part?: boolean
  children: ReactNode
}

/** One name and its amount: the name on the left, the amount on the right. */
function Line({ label, series, part = false, children }: LineProps) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-0.5", part ? "pl-3 text-fs-label text-ink-soft" : "text-fs-body-sm")}>
      <dt className={cn("flex min-w-0 items-center gap-1.5", !part && "text-ink-mid")}>
        {series !== undefined && <Swatch series={series} />}
        <span className="min-w-0 break-all">{label}</span>
      </dt>
      <dd className="shrink-0 text-right tabular-nums">{children}</dd>
    </div>
  )
}

const TYPE: Record<PlanDestination["type"], string> = { s3: "s3", remote: "remote", local: "local" }

interface DestinationProps {
  destination: PlanDestination
  estimate: DestinationEstimate
}

/** What one destination holds and costs with the policies that copy to it. */
function Destination({ destination, estimate }: DestinationProps) {
  const { cost } = estimate
  const parts: MeterPart[] = [
    { series: "other", value: estimate.othersBytes, title: `他のサービス ${sizeText(estimate.othersBytes)}` },
    { series: "left", value: estimate.leftBytes, title: `調整した内容に無いデータ ${sizeText(estimate.leftBytes)}` },
    ...estimate.policies.map((one) => ({ series: one.policy.slot, value: totalBytes(one.usage), title: `${one.policy.name} ${sizeText(totalBytes(one.usage))}` })),
  ]
  const held = estimate.othersBytes + estimate.leftBytes + estimate.plannedBytes

  return (
    <section aria-label={`${destination.label} の見積もり`} className="border-t border-brand-soft py-3 first:border-t-0 first:pt-0">
      <h3 className="flex flex-wrap items-center gap-1.5 text-fs-body-sm font-bold text-ink">
        <TextLink to={`/destinations/${destination.name}`}>{destination.label}</TextLink>
        <Tag>{TYPE[destination.type]}</Tag>
        {destination.closed && <Tag>新しく選べない</Tag>}
      </h3>
      {destination.capacityBytes !== null && (
        <div className="mt-2">
          <PartsMeter parts={parts} max={destination.capacityBytes} label={`${destination.label} の容量 ${sizeText(destination.capacityBytes)} のうち、${sizeText(held)} を使う見積もり`} />
        </div>
      )}
      <dl className="mt-1.5">
        {estimate.policies.map((one) => (
          <div key={one.policy.id}>
            <Line label={one.policy.name} series={one.policy.slot}>{sizeText(totalBytes(one.usage))}</Line>
            <Line label="最新の写し" part>{sizeText(one.usage.latestBytes)}</Line>
            <Line label="過去の時点の内容" part>{sizeText(one.usage.historyBytes)}</Line>
          </div>
        ))}
        <Line label="他のサービス" series="other">{sizeText(estimate.othersBytes)}</Line>
        {estimate.leftBytes > 0 && <Line label="このサービスの、調整した内容に無いデータ" series="left">{sizeText(estimate.leftBytes)}</Line>}
        <Line label="容量">{destination.capacityBytes === null ? "上限なし" : sizeText(destination.capacityBytes)}</Line>
        {estimate.freeBytes !== null && estimate.freeBytes >= 0 && <Line label="空き">{sizeText(estimate.freeBytes)}</Line>}
      </dl>
      {estimate.freeBytes !== null && estimate.freeBytes < 0 && (
        <p className="mt-1"><StatusTag tone="critical" mark="cross">{`容量が ${sizeText(-estimate.freeBytes)} 足りない`}</StatusTag></p>
      )}

      {estimate.policies.length > 0 && (
        cost === null
          ? <p className="mt-2 text-fs-label text-ink-soft">単価が分からないので、費用を出せません。</p>
          : (
              <dl className="mt-2 border-t border-brand-soft pt-2">
                <Line label="月の費用">{yen(cost.monthlyYen)}</Line>
                {cost.monthly !== null && (
                  <>
                    <Line label="保存" part>{yen(cost.monthly.storageYen)}</Line>
                    <Line label="最低の保存期間の分" part>{yen(cost.monthly.minDurationYen)}</Line>
                    <Line label="128 KiB より小さい object の分" part>{`${yen(cost.monthly.smallObjectYen)}${cost.monthly.smallIsUpperBound ? " まで" : ""}`}</Line>
                    <Line label="request" part>{yen(cost.monthly.requestYen)}</Line>
                  </>
                )}
                {cost.firstRunYen !== null && <Line label="初回の実行の request">{yen(cost.firstRunYen)}</Line>}
                <Line label="全体を 1 回戻す費用">{yen(cost.restoreYen)}</Line>
                {cost.restore !== null && (
                  <>
                    <Line label="取り出し" part>{yen(cost.restore.retrievalYen)}</Line>
                    <Line label="AWS の外への転送" part>{yen(cost.restore.transferYen)}</Line>
                    <Line label="request" part>{yen(cost.restore.requestYen)}</Line>
                  </>
                )}
              </dl>
            )
      )}
      {cost?.monthly?.smallIsUpperBound === true && (
        <p className="mt-1 text-fs-label leading-relaxed text-ink-soft">
          128 KiB より小さいファイルを数えていない scan の結果があります。zuke scan を実行し直すと、この分を正確に出せます。
        </p>
      )}
    </section>
  )
}

interface EstimatesProps {
  destinations: PlanDestination[]
  estimate: PlanEstimate
  rate: { yenPerUsd: number, date: string | null }
  priceLists: { region: string, publishedAt: string | null }[]
}

/**
 * What the plan is estimated to hold and to cost at each destination, worked
 * out again whenever the owner changes a value. The estimates are on the high
 * side: they are made from sizes and modification times, before anything is
 * copied.
 */
export function Estimates({ destinations, estimate, rate, priceLists }: EstimatesProps) {
  const monthly = estimate.destinations.reduce((sum, one) => sum + (one.cost?.monthlyYen ?? 0), 0)
  const unknown = estimate.destinations.some((one) => one.policies.length > 0 && one.cost === null)
  const usesAws = estimate.destinations.some((one) => one.policies.length > 0 && one.cost?.monthly != null)

  return (
    <>
      {estimate.unplaced.length > 0 && (
        <p className="mb-3 flex flex-wrap items-center gap-1.5 text-fs-label text-warn-fg">
          <StatusTag tone="warning" mark="alert">保存先を選んでいないポリシー</StatusTag>
          {estimate.unplaced.map((one) => one.policy.name).join("、")}
        </p>
      )}
      {estimate.destinations.map((one) => {
        const destination = destinations.find((each) => each.name === one.name)
        return destination === undefined ? null : <Destination key={one.name} destination={destination} estimate={one} />
      })}
      <dl className="border-t border-border-soft pt-3">
        <div className="flex items-baseline justify-between gap-3 text-fs-body-sm font-bold text-ink">
          <dt>月の費用の合計</dt>
          <dd className="tabular-nums">{`${yen(monthly)}${unknown ? " + 分からない分" : ""}`}</dd>
        </div>
        <Line label="写さない directory">{sizeText(estimate.notCopiedBytes)}</Line>
      </dl>
      {usesAws && <div className="mt-2"><PriceNote rate={rate} lists={priceLists} /></div>}
    </>
  )
}
