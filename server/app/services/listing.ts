/**
 * The list of services, as its address asks for it: which services are
 * listed, in which order, and which page of them (`docs/screens.md`).
 *
 * **The address holds everything that changes the rows**, so that a list can
 * be given to somebody else as a link. Only what differs from the plain list
 * is written, and a value that means nothing is read as the plain one.
 *
 * **The number beside a choice is the number of services that the choice
 * would list**: the services that pass every other condition. The conditions
 * of one group widen the list, and the groups narrow it.
 *
 * The functions are pure, and the screen and the server both use them.
 */

import { SERVICE_STATUSES, type ServiceStatus, statusRank } from "./status"

export const LISTING_SORTS = ["status", "name", "restorable", "size", "growth"] as const

export type ListingSort = typeof LISTING_SORTS[number]

export type SortOrder = "asc" | "desc"

export const LISTING_SIZES = [20, 50, 100, "all"] as const

export type ListingSize = typeof LISTING_SIZES[number]

export const DEFAULT_SORT: ListingSort = "status"
export const DEFAULT_SIZE: ListingSize = 20

/** The longest text that a name is searched with, in characters. */
export const MAX_SEARCH = 100

/** The order that a sort starts with: the heaviest state, the first name, the newest, and the largest come first. */
export const FIRST_ORDER: Record<ListingSort, SortOrder> = {
  status: "desc",
  name: "asc",
  restorable: "desc",
  size: "desc",
  growth: "desc",
}

export interface ListingQuery {
  /** A part of the name. Empty for every name. */
  name: string
  statuses: ServiceStatus[]
  /** The names of registered destinations. */
  destinations: string[]
  /** The services that copy to a destination that nobody registered. */
  unregistered: boolean
  /** Only the services that the reader is an owner of. */
  mine: boolean
  sort: ListingSort
  order: SortOrder
  size: ListingSize
  /** From 1. */
  page: number
}

export const PLAIN_LISTING: ListingQuery = {
  name: "",
  statuses: [],
  destinations: [],
  unregistered: false,
  mine: false,
  sort: DEFAULT_SORT,
  order: FIRST_ORDER[DEFAULT_SORT],
  size: DEFAULT_SIZE,
  page: 1,
}

export interface ListedService {
  id: string
  label: string
  status: ServiceStatus
  restorableAt: string | null
  /** The label is null for a destination that nobody registered. */
  destinations: { name: string, label: string | null }[]
  totalBytes: number | null
  growthBytes: number | null
  mine: boolean
}

function oneOf<T>(values: readonly T[], asked: string | null): T | undefined {
  return values.find((value) => String(value) === asked)
}

/** The text that a name is searched with. A longer one is cut between two characters, and reads the same from the address that it is written to. */
export function searchText(typed: string): string {
  return Array.from(typed.trim()).slice(0, MAX_SEARCH).join("").trim()
}

/** What an address asks for. */
export function listingQueryOf(params: URLSearchParams): ListingQuery {
  const sort = oneOf(LISTING_SORTS, params.get("sort")) ?? DEFAULT_SORT
  const page = params.get("page") ?? ""
  const statuses = new Set(params.getAll("status"))
  return {
    name: searchText(params.get("name") ?? ""),
    statuses: SERVICE_STATUSES.filter((status) => statuses.has(status)),
    destinations: [...new Set(params.getAll("destination").filter((name) => name !== ""))].sort(),
    unregistered: params.get("unregistered") === "1",
    mine: params.get("mine") === "1",
    sort,
    order: oneOf(["asc", "desc"] as const, params.get("order")) ?? FIRST_ORDER[sort],
    size: oneOf(LISTING_SIZES, params.get("size")) ?? DEFAULT_SIZE,
    page: /^[1-9]\d{0,8}$/.test(page) ? Number(page) : 1,
  }
}

/** The fields of an address, without the ones that say what the plain list is. */
export function listingFields(query: ListingQuery): [string, string][] {
  return [
    ...(query.name === "" ? [] : [["name", query.name] satisfies [string, string]]),
    ...query.statuses.map((status): [string, string] => ["status", status]),
    ...query.destinations.map((name): [string, string] => ["destination", name]),
    ...(query.unregistered ? [["unregistered", "1"] satisfies [string, string]] : []),
    ...(query.mine ? [["mine", "1"] satisfies [string, string]] : []),
    ...presentedFields(query),
    ...(query.page === 1 ? [] : [["page", String(query.page)] satisfies [string, string]]),
  ]
}

/** The fields that say how the rows are shown, and not which ones: a change of the conditions keeps them. */
export function presentedFields(query: ListingQuery): [string, string][] {
  return [
    ...(query.sort === DEFAULT_SORT ? [] : [["sort", query.sort] satisfies [string, string]]),
    ...(query.order === FIRST_ORDER[query.sort] ? [] : [["order", query.order] satisfies [string, string]]),
    ...(query.size === DEFAULT_SIZE ? [] : [["size", String(query.size)] satisfies [string, string]]),
  ]
}

/** The address of the list that a query asks for. */
export function listingPath(query: ListingQuery): string {
  const fields = listingFields(query)
  return fields.length === 0 ? "/" : `/?${new URLSearchParams(fields).toString()}`
}

/** Letters of full and half width, and of upper and lower case, are the same letter in a search. */
function folded(text: string): string {
  return text.normalize("NFKC").toLowerCase()
}

type Group = "name" | "status" | "destination" | "mine"

/** Whether a service passes every condition, apart from the ones of the group that is left out. */
function passes(one: ListedService, query: ListingQuery, except?: Group): boolean {
  if (except !== "name" && query.name !== "" && !folded(one.label).includes(folded(query.name))) return false
  if (except !== "status" && query.statuses.length > 0 && !query.statuses.includes(one.status)) return false
  if (except !== "destination" && (query.destinations.length > 0 || query.unregistered)) {
    const found = one.destinations.some((held) => held.label === null ? query.unregistered : query.destinations.includes(held.name))
    if (!found) return false
  }
  return except === "mine" || !query.mine || one.mine
}

/** Less than 0 when `a` comes first. A service with no value comes last in both orders. */
function compared(a: ListedService, b: ListedService, sort: ListingSort, order: SortOrder): number {
  const turned = (difference: number) => order === "asc" ? difference : -difference
  const byValue = (x: number | null, y: number | null): number => {
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return turned(x - y)
  }
  switch (sort) {
    case "status": return turned(statusRank(b.status) - statusRank(a.status))
    case "name": return turned(a.label.localeCompare(b.label, "ja"))
    case "restorable": return byValue(a.restorableAt === null ? null : Date.parse(a.restorableAt), b.restorableAt === null ? null : Date.parse(b.restorableAt))
    case "size": return byValue(a.totalBytes, b.totalBytes)
    case "growth": return byValue(a.growthBytes, b.growthBytes)
  }
}

export interface ListingChoices {
  statuses: { status: ServiceStatus, count: number }[]
  /** The registered destinations that a listed service copies to, and the ones that the address names. */
  destinations: { name: string, label: string, count: number }[]
  /** Null when no service copies to a destination that nobody registered. */
  unregistered: number | null
  mine: number
}

export interface Listing {
  rows: ListedService[]
  /** The services that pass the conditions, on every page. */
  total: number
  /** The page that is shown. A page after the last one shows the last one. */
  page: number
  /** The number of rows of a full page. Null for a list on one page. */
  perPage: number | null
  choices: ListingChoices
}

/** The part of the services that a query asks for. */
export function listingOf(services: ListedService[], query: ListingQuery): Listing {
  const found = services
    .filter((one) => passes(one, query))
    .sort((a, b) => compared(a, b, query.sort, query.order) || a.label.localeCompare(b.label, "ja") || (a.id < b.id ? -1 : 1))
  const perPage = query.size === "all" ? null : query.size
  const page = perPage === null ? 1 : Math.min(query.page, Math.max(1, Math.ceil(found.length / perPage)))

  const forStatus = services.filter((one) => passes(one, query, "status"))
  const forDestination = services.filter((one) => passes(one, query, "destination"))
  const labels = new Map(query.destinations.map((name) => [name, name]))
  for (const { name, label } of services.flatMap((one) => one.destinations)) {
    if (label !== null) labels.set(name, label)
  }
  const isUnregistered = (one: ListedService) => one.destinations.some((held) => held.label === null)

  return {
    rows: perPage === null ? found : found.slice((page - 1) * perPage, page * perPage),
    total: found.length,
    page,
    perPage,
    choices: {
      statuses: SERVICE_STATUSES.map((status) => ({ status, count: forStatus.filter((one) => one.status === status).length })),
      destinations: [...labels]
        .map(([name, label]) => ({ name, label, count: forDestination.filter((one) => one.destinations.some((held) => held.label !== null && held.name === name)).length }))
        .sort((a, b) => a.label.localeCompare(b.label, "ja") || (a.name < b.name ? -1 : 1)),
      unregistered: query.unregistered || services.some(isUnregistered) ? forDestination.filter(isUnregistered).length : null,
      mine: services.filter((one) => one.mine && passes(one, query, "mine")).length,
    },
  }
}
