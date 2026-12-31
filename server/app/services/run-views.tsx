import { Fragment } from "react"
import { Link } from "react-router"

import { DestinationName } from "~/destinations/views"
import { formatDuration, formatInstant, formatNumber, formatSize } from "~/format"
import { NoteRow, Table, Td, Th, Tr } from "~/ui"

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
  /** What went wrong, on one line. Null for a run with no problem. */
  problem: string | null
  sentBytes: number | null
  /** What the destination has after the run: the newest copy and the earlier contents. */
  totalBytes: number | null
}

/** How long a run took, by the clock of the host. Null while it has no end. */
export function elapsedSeconds(startedAt: string, finishedAt: string | null): number | null {
  if (finishedAt === null) return null
  return Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000)
}

/** What a run says went wrong, on one line: the start of the reason, or how many files it could not copy. */
export function problemOf(reason: string | null, failedFiles: number | null): string | null {
  if (reason !== null) return firstLine(reason)
  return failedFiles === null || failedFiles === 0 ? null : `コピーできなかったファイルが ${formatNumber(failedFiles)} 個あります。`
}

/** The first line of the reason of a failure, for a row of a table. The whole text is on the screen of the run. */
function firstLine(reason: string): string {
  const line = reason.split("\n", 1)[0] ?? ""
  return line.length > 240 ? `${line.slice(0, 240)}…` : line
}

interface RunLinesTableProps {
  caption: string
  serviceId: string
  runs: RunLineView[]
  /** `recent` leaves out the destination, the total size and the reasons: the overview has them in the table above. */
  columns: "recent" | "history"
}

/** The runs of a service, one on a line. The time of a run opens the screen of the run. */
export function RunLinesTable({ caption, serviceId, runs, columns }: RunLinesTableProps) {
  const history = columns === "history"
  return (
    <Table caption={caption}>
      <thead>
        <tr>
          <Th>開始</Th>
          <Th>ポリシー</Th>
          <Th>ホスト</Th>
          {history && <Th>保存先</Th>}
          <Th>結果</Th>
          <Th align="right">コピーした量</Th>
          {history && <Th align="right">サイズ</Th>}
          <Th align="right">所要時間</Th>
        </tr>
      </thead>
      <tbody>
        {runs.map((one) => {
          const elapsed = elapsedSeconds(one.startedAt, one.finishedAt)
          const problem = history ? one.problem : null
          return (
            <Fragment key={one.id}>
              <Tr joined={problem !== null}>
                <Td nowrap>
                  <Link to={`/services/${serviceId}/runs/${one.id}`} className="text-brand tabular-nums underline-offset-2 hover:text-brand-deep hover:underline">
                    {formatInstant(one.startedAt)}
                  </Link>
                </Td>
                <Td nowrap>{one.policy}</Td>
                <Td nowrap>{one.host}</Td>
                {history && <Td>{one.destination !== null && <DestinationName name={one.destination.name} label={one.destination.label} />}</Td>}
                <Td nowrap><RunStatusTag status={one.status} stopped={one.stopped} /></Td>
                <Td align="right">{one.sentBytes !== null && formatSize(one.sentBytes)}</Td>
                {history && <Td align="right">{one.totalBytes !== null && formatSize(one.totalBytes)}</Td>}
                <Td align="right">{elapsed !== null && formatDuration(elapsed)}</Td>
              </Tr>
              {problem !== null && <NoteRow span={8} tone={one.status === "partial" ? "warn" : "critical"}>{problem}</NoteRow>}
            </Fragment>
          )
        })}
      </tbody>
    </Table>
  )
}
