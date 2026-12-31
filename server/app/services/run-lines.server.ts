import { problemOf, type RunLineView } from "./run-views"
import type { RunLine } from "./state.server"

/** A run as a table shows it. `labels` has what the screens call each registered destination. */
export function runLineView(one: RunLine, labels: Map<string, string>): RunLineView {
  return {
    id: one.id,
    host: one.host,
    policy: one.policy,
    status: one.status,
    stopped: one.stopped,
    startedAt: one.startedAt.toISOString(),
    finishedAt: one.finishedAt?.toISOString() ?? null,
    destination: one.destination === null ? null : { name: one.destination, label: labels.get(one.destination) ?? null },
    problem: problemOf(one.reason, one.failedFiles),
    sentBytes: one.sentBytes,
    // A partial run that failed after its snapshot says the size of the newest copy only.
    totalBytes: one.currentBytes === null || one.historyBytes === null ? null : one.currentBytes + one.historyBytes,
  }
}
