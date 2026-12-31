import { formatDay, formatSize, formatUsd, formatYen } from "~/format"
import { Dash, Meter, Soft, Tag, TextLink } from "~/ui"

/** The dollar-yen rate, as a loader hands it to a screen. */
export interface RateView {
  yenPerUsd: number
  /** `YYYY-MM-DD`. Null for the default, which no fetch gave. */
  date: string | null
}

/** The price list of one region, as a loader hands it to a screen. */
export interface PriceListView {
  region: string
  /** When AWS published it, as an ISO time. Null for the default, which no fetch gave. */
  publishedAt: string | null
}

/** The address of the screen of a destination. A registered name has only characters that an address takes as they are. */
export function destinationPath(name: string): string {
  return `/destinations/${name}`
}

interface DestinationNameProps {
  /** The name that a configuration file has. */
  name: string
  /** What the screens call the destination. Null for a name that nobody registered. */
  label: string | null
}

/**
 * A destination in a line or a cell: what the screens call it, as a link to
 * its screen. A name that nobody registered is shown as the configuration
 * file has it, and is said to be unregistered.
 */
export function DestinationName({ name, label }: DestinationNameProps) {
  if (label !== null) return <TextLink plain to={destinationPath(name)}>{label}</TextLink>
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {name}
      <Tag>未登録</Tag>
    </span>
  )
}

/** The destinations of a service, one on a line. */
export function DestinationNames({ items }: { items: DestinationNameProps[] }) {
  return (
    <span className="flex flex-col items-start gap-0.5">
      {items.map((one) => <DestinationName key={one.name} name={one.name} label={one.label} />)}
    </span>
  )
}

/** The type of a destination, as a configuration file writes it. */
export function TypeTag({ type }: { type: string }) {
  return <Tag>{type}</Tag>
}

interface UsageProps {
  usageBytes: number
  /** Null is a destination with no limit. */
  capacityBytes: number | null
}

/** How much a destination holds, of how much it can: the two numbers, a bar, and what is left. */
export function Usage({ usageBytes, capacityBytes }: UsageProps) {
  if (capacityBytes === null) {
    return (
      <>
        {formatSize(usageBytes)}
        <Soft>{" / 上限なし"}</Soft>
      </>
    )
  }
  const free = capacityBytes - usageBytes
  // Rounded down, so that the bar is said to be full only when nothing is left.
  const label = free < 0 || capacityBytes <= 0 ? "容量を超えて使用" : `容量の ${Math.floor(usageBytes / capacityBytes * 100)}% を使用`
  return (
    <>
      {formatSize(usageBytes)}
      <Soft>{` / ${formatSize(capacityBytes)}`}</Soft>
      <span className="mt-1 block">
        <Meter value={usageBytes} max={capacityBytes} label={label} />
      </span>
      <span className="mt-0.5 block text-fs-label text-ink-soft">
        {free >= 0 ? `空き ${formatSize(free)}` : `容量超過 ${formatSize(-free)}`}
      </span>
    </>
  )
}

interface PriceProps {
  /** Yen for one TiB. Null when the price could not be worked out. */
  yen: number | null
  /** The price in US dollars for one GiB that the yen were worked out from. */
  usd?: number | null
  /** `month` is a price of keeping, for each month. */
  per: "month" | "once"
}

/** A unit price in yen for one TiB, with the price in US dollars that it came from under it. */
export function UnitPrice({ yen, usd = null, per }: PriceProps) {
  if (yen === null) return <Dash />
  return (
    <>
      {`${formatYen(yen)} 円/TiB${per === "month" ? "/月" : ""}`}
      {usd !== null && <span className="mt-0.5 block text-fs-label text-ink-soft">{`${formatUsd(usd)} USD/GB${per === "month" ? "/月" : ""}`}</span>}
    </>
  )
}

function rateText(rate: RateView): string {
  const from = rate.date === null ? "既定値" : `日本銀行 ${formatDay(rate.date)}`
  return `1 USD = ${rate.yenPerUsd} 円 (${from})`
}

function listText(lists: PriceListView[]): string {
  const version = (one: PriceListView) => one.publishedAt === null ? "未取得のため既定値" : `${formatDay(one.publishedAt)} 版`
  const [only] = lists
  if (only !== undefined && lists.length === 1) return `price list: ${version(only)}`
  return `price list: ${lists.map((one) => `${one.region} は${one.publishedAt === null ? "" : " "}${version(one)}`).join("、")}`
}

/**
 * What the prices of AWS on a screen were worked out with: the dollar-yen
 * rate and its day, and which price list. A default says that it is one.
 */
export function PriceNote({ rate, lists }: { rate: RateView, lists: PriceListView[] }) {
  if (lists.length === 0) return null
  return <p className="text-fs-label leading-relaxed text-ink-soft">{`換算レート: ${rateText(rate)}、AWS の ${listText(lists)}`}</p>
}
