import { type StatusMark, StatusTag, type StatusTone } from "~/ui"

import type { RunStatus, ServiceStatus } from "./status"

interface Look {
  label: string
  tone: StatusTone
  mark: StatusMark
}

/** What a service shows for its state (`docs/screens.md`). */
export const SERVICE_STATUS: Record<ServiceStatus, Look> = {
  "failure": { label: "失敗", tone: "critical", mark: "cross" },
  "running": { label: "実行中", tone: "running", mark: "dots" },
  "success": { label: "成功", tone: "success", mark: "check" },
  "not-installed": { label: "未導入", tone: "idle", mark: "dash" },
  "no-backup": { label: "backup しない", tone: "idle", mark: "dash" },
  "ended": { label: "終了", tone: "idle", mark: "dash" },
}

export function ServiceStatusTag({ status }: { status: ServiceStatus }) {
  const look = SERVICE_STATUS[status]
  return <StatusTag tone={look.tone} mark={look.mark}>{look.label}</StatusTag>
}

/** What a run shows for its result. */
export const RUN_STATUS: Record<RunStatus | "stopped", Look> = {
  running: { label: "実行中", tone: "running", mark: "dots" },
  success: { label: "成功", tone: "success", mark: "check" },
  partial: { label: "一部失敗", tone: "warning", mark: "alert" },
  failure: { label: "失敗", tone: "critical", mark: "cross" },
  skipped: { label: "見送り", tone: "idle", mark: "dash" },
  stopped: { label: "途中で止まった", tone: "critical", mark: "cross" },
}

interface RunStatusTagProps {
  status: RunStatus
  /** True for a run with no result that a later run of the same host and policy followed. */
  stopped?: boolean
}

export function RunStatusTag({ status, stopped = false }: RunStatusTagProps) {
  const look = RUN_STATUS[stopped ? "stopped" : status]
  return <StatusTag tone={look.tone} mark={look.mark}>{look.label}</StatusTag>
}
