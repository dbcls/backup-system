/**
 * The history of the runs of a service, as its address asks for it: which
 * runs are listed, and which page of them (`docs/screens.md`).
 *
 * The runs are read a page at a time, so the numbers beside the choices come
 * from how many runs there are of each host, policy and result
 * (`runGroups` in `state.server.ts`).
 *
 * The functions are pure, and the screen and the server both use them.
 */

import type { RunStatus } from "./status"

/** The result that a screen shows for a run: `stopped` is a run with no result that a later one followed. */
export type ShownStatus = RunStatus | "stopped"

export const SHOWN_STATUSES = ["failure", "partial", "stopped", "running", "success", "skipped"] as const satisfies readonly ShownStatus[]

export const HISTORY_SIZES = [20, 50, 100] as const

export type HistorySize = typeof HISTORY_SIZES[number]

export const DEFAULT_HISTORY_SIZE: HistorySize = 20

export interface HistoryQuery {
  statuses: ShownStatus[]
  policies: string[]
  hosts: string[]
  size: HistorySize
  /** From 1. */
  page: number
}

export const PLAIN_HISTORY: HistoryQuery = { statuses: [], policies: [], hosts: [], size: DEFAULT_HISTORY_SIZE, page: 1 }

/** The names that an address has. Postgres refuses a text with a NUL character, so no run has such a name. */
function namesOf(params: URLSearchParams, field: string): string[] {
  return [...new Set(params.getAll(field).filter((name) => name !== "" && !name.includes("\u0000")))].sort()
}

/** What an address asks for. A value that means nothing is read as the plain one. */
export function historyQueryOf(params: URLSearchParams): HistoryQuery {
  const statuses = new Set(params.getAll("status"))
  const page = params.get("page") ?? ""
  return {
    statuses: SHOWN_STATUSES.filter((status) => statuses.has(status)),
    policies: namesOf(params, "policy"),
    hosts: namesOf(params, "host"),
    size: HISTORY_SIZES.find((size) => String(size) === params.get("size")) ?? DEFAULT_HISTORY_SIZE,
    page: /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1,
  }
}

/** The address of the history that a query asks for, under the address of the screen. */
export function historyPath(screen: string, query: HistoryQuery): string {
  const fields: [string, string][] = [
    ...query.statuses.map((one): [string, string] => ["status", one]),
    ...query.policies.map((one): [string, string] => ["policy", one]),
    ...query.hosts.map((one): [string, string] => ["host", one]),
    ...(query.size === DEFAULT_HISTORY_SIZE ? [] : [["size", String(query.size)] satisfies [string, string]]),
    ...(query.page === 1 ? [] : [["page", String(query.page)] satisfies [string, string]]),
  ]
  return fields.length === 0 ? screen : `${screen}?${new URLSearchParams(fields).toString()}`
}

/** How many runs a service has of one host, one policy and one result. */
export interface RunGroup {
  host: string
  policy: string
  status: ShownStatus
  count: number
}

type Conditions = Pick<HistoryQuery, "statuses" | "policies" | "hosts">

function passes(group: RunGroup, query: Conditions, except?: keyof Conditions): boolean {
  const kept = <T>(asked: T[], value: T) => asked.length === 0 || asked.includes(value)
  return (except === "statuses" || kept(query.statuses, group.status))
    && (except === "policies" || kept(query.policies, group.policy))
    && (except === "hosts" || kept(query.hosts, group.host))
}

export interface HistoryChoices {
  statuses: { name: ShownStatus, count: number }[]
  policies: { name: string, count: number }[]
  hosts: { name: string, count: number }[]
}

export interface HistoryCounts {
  /** The runs that pass the conditions, on every page. */
  total: number
  /** The page that is shown. A page after the last one shows the last one. */
  page: number
  choices: HistoryChoices
}

/** The numbers of a history: the runs that pass, and beside each choice, the runs that it would list. */
export function historyCounts(groups: RunGroup[], query: HistoryQuery): HistoryCounts {
  const sum = (kept: (group: RunGroup) => boolean) => groups.reduce((total, group) => kept(group) ? total + group.count : total, 0)
  // A name that the address has is a choice even when no run has it: the reader takes it back there.
  const names = (field: "policy" | "host", asked: string[]) => [...new Set([...groups.map((group) => group[field]), ...asked])].sort()
  const total = sum((group) => passes(group, query))
  return {
    total,
    page: Math.min(query.page, Math.max(1, Math.ceil(total / query.size))),
    choices: {
      statuses: SHOWN_STATUSES.map((name) => ({ name, count: sum((group) => group.status === name && passes(group, query, "statuses")) })),
      policies: names("policy", query.policies).map((name) => ({ name, count: sum((group) => group.policy === name && passes(group, query, "policies")) })),
      hosts: names("host", query.hosts).map((name) => ({ name, count: sum((group) => group.host === name && passes(group, query, "hosts")) })),
    },
  }
}
