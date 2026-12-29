import { type PointerEvent, useState } from "react"

import { labelledPositions, type ScaleTick } from "./chart-scale"
import { cn } from "./cn"
import { type Series, seriesBg, seriesFill, seriesStroke } from "./series"
import { Table, Td, Th, Tr } from "./table"

/** What a line stands for: a series, or the sum of the series. */
export type LineOf = Series | "total"

export interface ChartLine {
  /** What tells the line from the others. */
  key: string
  /** What the legend, the readout and the table call the line. */
  name: string
  of: LineOf
  /** One value for each position of the figure. Null where there is none: the line starts later. */
  values: (number | null)[]
}

interface LineChartProps {
  /** What the figure shows, for a reader who does not see it. */
  label: string
  /** What each position is, as the axis, the readout and the table write it: a day. */
  positions: string[]
  /** The heading of the column of the positions in the table. */
  positionName: string
  lines: ChartLine[]
  /** The top of the value axis, and its lines. */
  top: number
  ticks: ScaleTick[]
  /** How a value is written. */
  format: (value: number) => string
}

// The figure is drawn in these units and scaled to the width that it is given.
const WIDTH = 1000
const HEIGHT = 250
const LEFT = 62
const RIGHT = 88
const TOP = 12
const BOTTOM = 26
const READOUT = 250

const TEXT = "fill-ink-soft text-[11px]"

function strokeOf(of: LineOf): string {
  return of === "total" ? "stroke-ink" : seriesStroke(of)
}

function fillOf(of: LineOf): string {
  return of === "total" ? "fill-ink" : seriesFill(of)
}

function bgOf(of: LineOf): string {
  return of === "total" ? "bg-ink" : seriesBg(of)
}

function short(name: string): string {
  return name.length > 24 ? `${name.slice(0, 23)}…` : name
}

/**
 * Values over time, as lines on one axis that starts at nothing. The sum of
 * the series is the dark line, over a light wash.
 *
 * **A line is never told by its color alone.** The legend names every line
 * beside a stroke of its color, the readout under the pointer lists every
 * line of a position, and the table under the figure has every value.
 *
 * Every length and every position is an attribute of an SVG shape: the
 * Content Security Policy of the Zuke server refuses inline styles.
 */
export function LineChart({ label, positions, positionName, lines, top, ticks, format }: LineChartProps) {
  const [at, setAt] = useState<number | null>(null)
  const count = positions.length
  const x = (index: number): number => count <= 1 ? LEFT : LEFT + (WIDTH - LEFT - RIGHT) * index / (count - 1)
  const y = (value: number): number => TOP + (HEIGHT - TOP - BOTTOM) * (1 - Math.min(1, Math.max(0, top > 0 ? value / top : 0)))
  const round = (value: number): string => value.toFixed(1)

  /** The path of a line through its values, from the first position that has one. */
  const pathOf = (values: (number | null)[]): string => {
    let path = ""
    values.forEach((value, index) => {
      if (value === null) return
      path += `${path === "" ? "M" : "L"}${round(x(index))},${round(y(value))}`
    })
    return path
  }
  const lastOf = (values: (number | null)[]): { index: number, value: number } | null => {
    for (let index = values.length - 1; index >= 0; index--) {
      const value = values[index]
      if (value !== null && value !== undefined) return { index, value }
    }
    return null
  }

  const total = lines.find((line) => line.of === "total")
  const totalFirst = total?.values.findIndex((value) => value !== null) ?? -1
  const totalLast = total === undefined ? null : lastOf(total.values)

  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0 || count === 0) return
    const inUnits = (event.clientX - box.left) / box.width * WIDTH
    const index = count <= 1 ? 0 : Math.round((inUnits - LEFT) / (WIDTH - LEFT - RIGHT) * (count - 1))
    setAt(Math.min(count - 1, Math.max(0, index)))
  }

  const readoutHeight = 30 + lines.length * 18
  const readoutX = at === null ? 0 : x(at) > WIDTH / 2 ? x(at) - READOUT - 12 : x(at) + 12

  return (
    <div className="flex flex-col gap-2">
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width="100%"
        className="block touch-pan-y"
        onPointerMove={move}
        onPointerLeave={() => { setAt(null) }}
      >
        {ticks.map((tick) => (
          <g key={tick.value}>
            <line x1={LEFT} x2={WIDTH - RIGHT} y1={round(y(tick.value))} y2={round(y(tick.value))} strokeWidth="1" className={tick.value === 0 ? "stroke-border-soft" : "stroke-brand-soft"} />
            <text x={LEFT - 8} y={round(y(tick.value) + 4)} textAnchor="end" className={TEXT}>{tick.label}</text>
          </g>
        ))}
        {labelledPositions(count, 6).map((index) => (
          <text key={index} x={round(x(index))} y={HEIGHT - 6} textAnchor={index === 0 ? "start" : index === count - 1 ? "end" : "middle"} className={TEXT}>
            {positions[index]}
          </text>
        ))}

        {total !== undefined && totalFirst >= 0 && totalLast !== null && (
          <path
            d={`${pathOf(total.values)}L${round(x(totalLast.index))},${round(y(0))}L${round(x(totalFirst))},${round(y(0))}Z`}
            fillOpacity="0.06"
            className="fill-ink"
          />
        )}
        {lines.map((line) => (
          <path key={line.key} d={pathOf(line.values)} fill="none" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" className={strokeOf(line.of)} />
        ))}
        {lines.map((line) => {
          const last = lastOf(line.values)
          return last === null ? null : <circle key={line.key} cx={round(x(last.index))} cy={round(y(last.value))} r="4" strokeWidth="2" className={cn("stroke-surface", fillOf(line.of))} />
        })}
        {totalLast !== null && (
          <text x={round(x(totalLast.index) + 9)} y={round(y(totalLast.value) + 4)} className="fill-ink text-[11px] font-semibold">{format(totalLast.value)}</text>
        )}

        {at !== null && (
          <g>
            <line x1={round(x(at))} x2={round(x(at))} y1={TOP} y2={HEIGHT - BOTTOM} strokeWidth="1" className="stroke-ink-softer" />
            <g transform={`translate(${round(readoutX)} ${TOP + 2})`}>
              <rect width={READOUT} height={readoutHeight} rx="6" strokeWidth="1" className="fill-surface stroke-border-soft" />
              <text x="10" y="18" className={TEXT}>{positions[at]}</text>
              {lines.map((line, row) => {
                const value = line.values[at]
                return (
                  <g key={line.key} transform={`translate(0 ${24 + row * 18})`}>
                    <line x1="10" x2="22" y1="8" y2="8" strokeWidth="2" strokeLinecap="round" className={strokeOf(line.of)} />
                    <text x="28" y="12" className="fill-ink-mid text-[11px]">{short(line.name)}</text>
                    <text x={READOUT - 10} y="12" textAnchor="end" className="fill-ink text-[11px] font-semibold">{value === null || value === undefined ? "–" : format(value)}</text>
                  </g>
                )
              })}
            </g>
          </g>
        )}
      </svg>

      {lines.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-fs-label text-ink-mid">
          {lines.map((line) => (
            <li key={line.key} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={cn("inline-block h-0.5 w-3 shrink-0 rounded-pill", bgOf(line.of))} />
              {line.name}
            </li>
          ))}
        </ul>
      )}

      <details className="text-fs-body-sm">
        <summary className="w-fit cursor-pointer text-fs-label font-semibold text-brand hover:text-brand-deep">値を表で見る</summary>
        <div className="mt-2 max-h-80 overflow-y-auto">
          <Table caption={`${label} (表)`}>
            <thead>
              <tr>
                <Th>{positionName}</Th>
                {lines.map((line) => <Th key={line.key} align="right">{line.name}</Th>)}
              </tr>
            </thead>
            <tbody>
              {positions.map((_, fromEnd) => {
                // The newest first: a reader of the table wants today.
                const index = count - 1 - fromEnd
                return (
                  <Tr key={positions[index]}>
                    <Td nowrap>{positions[index]}</Td>
                    {lines.map((line) => {
                      const value = line.values[index]
                      return <Td key={line.key} align="right">{value === null || value === undefined ? "–" : format(value)}</Td>
                    })}
                  </Tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      </details>
    </div>
  )
}
