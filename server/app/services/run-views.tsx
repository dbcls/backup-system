import { Link } from "react-router"

import { DestinationName } from "~/destinations/views"
import { formatDuration, formatInstant, formatSize } from "~/format"
import { Dash, Mono, Table, Td, Th, Tr } from "~/ui"

import type { RunStatus } from "./status"
import { RunStatusTag } from "./status-view"

/** A run, as a loader hands it to a table: the times are ISO texts. */
export interface RunLineView {
  id: string
  host: string
  policy: string
  status: RunStatus
  stopped: boolean
  startedAt: string
  finishedAt: string | null
  /** The destination that the run copied to. Its label is null when nobody registered the name. */
  destination: { name: string, label: string | null } | null
  reason: string | null
  sentBytes: number | null
  /** What the destination has after the run: the newest copy and the earlier contents. */
  totalBytes: number | null
}

/** How long a run took, by the clock of the host. Null while it has no end. */
export function elapsedSeconds(startedAt: string, finishedAt: string | null): number | null {
  if (finishedAt === null) return null
  return Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000)
}

/** The first line of the reason of a failure, for a cell of a table. The whole text is on the screen of the run. */
function firstLine(reason: string): string {
  const line = reason.split("\n", 1)[0] ?? ""
  return line.length > 120 ? `${line.slice(0, 120)}…` : line
}

interface RunLinesTableProps {
  caption: string
  serviceId: string
  runs: RunLineView[]
  /** `recent` leaves out the destination and the total size: the overview has them in the table above. */
  columns: "recent" | "history"
}

/** The runs of a service, one on a line. The time of a run opens the screen of the run. */
export function RunLinesTable({ caption, serviceId, runs, columns }: RunLinesTableProps) {
  const history = columns === "history"
  return (
    <Table caption={caption}>
      <thead>
        <tr>
          <Th>始めた時刻</Th>
          <Th>ホスト</Th>
          <Th>ポリシー</Th>
          {history && <Th>保存先</Th>}
          <Th>結果</Th>
          <Th align="right">写した量</Th>
          {history && <Th align="right">合計の大きさ</Th>}
          <Th align="right">かかった時間</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((one) => {
          const elapsed = elapsedSeconds(one.startedAt, one.finishedAt)
          return (
            <Tr key={one.id}>
              <Td nowrap>
                <Link to={`/services/${serviceId}/runs/${one.id}`} className="font-mono text-fs-label tracking-mono text-brand underline-offset-2 hover:text-brand-deep hover:underline">
                  {formatInstant(one.startedAt)}
                </Link>
              </Td>
              <Td nowrap><Mono>{one.host}</Mono></Td>
              <Td nowrap><Mono>{one.policy}</Mono></Td>
              {history && <Td>{one.destination === null ? <Dash /> : <DestinationName name={one.destination.name} label={one.destination.label} />}</Td>}
              <Td>
                <RunStatusTag status={one.status} stopped={one.stopped} />
                {one.reason !== null && <span className="mt-1 block text-fs-label break-all text-ink-soft">{firstLine(one.reason)}</span>}
              </Td>
              <Td align="right">{one.sentBytes === null ? <Dash /> : formatSize(one.sentBytes)}</Td>
              {history && <Td align="right">{one.totalBytes === null ? <Dash /> : formatSize(one.totalBytes)}</Td>}
              <Td align="right">{elapsed === null ? <Dash /> : formatDuration(elapsed)}</Td>
            </Tr>
          )
        })}
      </tbody>
    </Table>
  )
}
