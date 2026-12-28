import type { RunLineView } from "./run-views"
import type { RunLine } from "./state.server"

/** A run as a table shows it. */
export function runLineView(one: RunLine): RunLineView {
  return {
    id: one.id,
    host: one.host,
    policy: one.policy,
    status: one.status,
    stopped: one.stopped,
    startedAt: one.startedAt.toISOString(),
    finishedAt: one.finishedAt?.toISOString() ?? null,
    destination: one.destination,
    reason: one.reason,
    sentBytes: one.sentBytes,
    // A partial run that failed after its snapshot says the size of the newest copy only.
    totalBytes: one.currentBytes === null || one.historyBytes === null ? null : one.currentBytes + one.historyBytes,
  }
}
