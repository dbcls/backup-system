import fc from "fast-check"
import { describe, expect, it } from "vitest"

import {
  DEFAULT_SIZE,
  DEFAULT_SORT,
  FIRST_ORDER,
  type ListedService,
  LISTING_SIZES,
  LISTING_SORTS,
  listingFields,
  listingOf,
  listingPath,
  type ListingQuery,
  listingQueryOf,
  MAX_SEARCH,
  PLAIN_LISTING,
  presentedFields,
} from "./listing"
import { SERVICE_STATUSES, statusRank } from "./status"

const REGISTERED = { d1: "Object storage", d2: "NAS", d3: "テープ" } as const

const ask = (search: string) => listingQueryOf(new URLSearchParams(search))
const query = (part: Partial<ListingQuery> = {}): ListingQuery => ({ ...PLAIN_LISTING, ...part })
const again = (one: ListingQuery) => listingQueryOf(new URLSearchParams(listingFields(one)))

function service(part: Partial<ListedService> & { id: string }): ListedService {
  return { label: part.id, status: "success", restorableAt: null, destinations: [], totalBytes: null, growthBytes: null, mine: false, ...part }
}

const idsOf = (rows: ListedService[]) => rows.map((one) => one.id)

// A small alphabet, so that names repeat and searches find something.
const label = fc.string({ unit: fc.constantFrom("a", "A", "ａ", "b", "1", "１", "ア", "ｱ", "あ", " "), maxLength: 4 })

const destination = fc.constantFrom(
  ...Object.entries(REGISTERED).map(([name, shown]) => ({ name, label: shown })),
  { name: "typed", label: null },
  { name: "other", label: null },
)

const bytes = fc.option(fc.integer({ min: -5, max: 5 }))

const listed: fc.Arbitrary<ListedService> = fc.record({
  id: fc.uuid(),
  label,
  status: fc.constantFrom(...SERVICE_STATUSES),
  restorableAt: fc.option(fc.integer({ min: 0, max: 5 }).map((day) => new Date(Date.UTC(2026, 11, 20 + day)).toISOString())),
  destinations: fc.uniqueArray(destination, { selector: (one) => one.name, maxLength: 3 }),
  totalBytes: bytes,
  growthBytes: bytes,
  mine: fc.boolean(),
})

const services = fc.uniqueArray(listed, { selector: (one) => one.id, maxLength: 60 })

const asked: fc.Arbitrary<ListingQuery> = fc.record({
  name: label.map((name) => name.trim()),
  statuses: fc.subarray([...SERVICE_STATUSES]),
  destinations: fc.subarray(["d1", "d2", "d3", "gone"]),
  unregistered: fc.boolean(),
  mine: fc.boolean(),
  sort: fc.constantFrom(...LISTING_SORTS),
  order: fc.constantFrom("asc" as const, "desc" as const),
  size: fc.constantFrom(...LISTING_SIZES),
  page: fc.integer({ min: 1, max: 5 }),
})

/** Any query that an address can ask for. */
const valid: fc.Arbitrary<ListingQuery> = fc.record({
  name: fc.string({ unit: "grapheme", maxLength: MAX_SEARCH }).filter((name) => name.trim() === name && name.length <= MAX_SEARCH),
  statuses: fc.subarray([...SERVICE_STATUSES]),
  destinations: fc.uniqueArray(fc.string({ unit: "grapheme", minLength: 1, maxLength: 20 }), { maxLength: 5 }).map((names) => [...names].sort()),
  unregistered: fc.boolean(),
  mine: fc.boolean(),
  sort: fc.constantFrom(...LISTING_SORTS),
  order: fc.constantFrom("asc" as const, "desc" as const),
  size: fc.constantFrom(...LISTING_SIZES),
  page: fc.integer({ min: 1, max: 999_999_999 }),
}, { noNullPrototype: true })

const KEYS = ["name", "status", "destination", "unregistered", "mine", "sort", "order", "size", "page", "x"]

const junk = fc.array(fc.tuple(
  fc.constantFrom(...KEYS),
  fc.oneof(fc.string({ unit: "binary", maxLength: 12 }), fc.constantFrom("", "0", "1", "-1", "all", "ALL", "asc", "name", "failure", "20", "1e3", "9999999999", "__proto__", "constructor")),
), { maxLength: 15 })

describe("the address of a list", () => {
  it("asks for what it was written from", () => {
    fc.assert(fc.property(valid, (one) => {
      expect(again(one)).toStrictEqual(one)
      expect(listingQueryOf(new URL(listingPath(one), "https://zuke.example.jp").searchParams)).toStrictEqual(one)
    }), { numRuns: 500 })
  })

  it("is read as a valid query, whatever it says", () => {
    fc.assert(fc.property(junk, (fields) => {
      const one = listingQueryOf(new URLSearchParams(fields))

      expect(one.name.length).toBeLessThanOrEqual(MAX_SEARCH)
      expect(one.statuses).toStrictEqual(SERVICE_STATUSES.filter((status) => one.statuses.includes(status)))
      expect(one.destinations).toStrictEqual([...new Set(one.destinations)].sort())
      expect(one.destinations).not.toContain("")
      expect(LISTING_SORTS).toContain(one.sort)
      expect(["asc", "desc"]).toContain(one.order)
      expect(LISTING_SIZES).toContain(one.size)
      expect(Number.isInteger(one.page) && one.page >= 1 && one.page <= 999_999_999).toBe(true)
    }), { numRuns: 1000 })
  })

  it("is / for the plain list, and for an address that means nothing", () => {
    expect(ask("")).toStrictEqual(PLAIN_LISTING)
    expect(listingPath(PLAIN_LISTING)).toBe("/")
    expect(listingPath(ask("name=+&status=bogus&destination=&unregistered=true&mine=0&sort=owner&order=up&size=10&page=0&x=1"))).toBe("/")
    expect(listingPath(ask(`sort=${DEFAULT_SORT}&order=${FIRST_ORDER[DEFAULT_SORT]}&size=${DEFAULT_SIZE}&page=1`))).toBe("/")
  })

  it("starts each sort with its own order, and writes only the other one", () => {
    for (const sort of LISTING_SORTS) {
      const first = FIRST_ORDER[sort]
      const turned = first === "asc" ? "desc" : "asc"

      expect(ask(`sort=${sort}`).order).toBe(first)
      expect(presentedFields(query({ sort, order: first })).map(([key]) => key)).not.toContain("order")
      expect(presentedFields(query({ sort, order: turned }))).toContainEqual(["order", turned])
    }
  })

  it("keeps how the rows are shown apart from which rows they are", () => {
    const one = query({ name: "a", statuses: ["failure"], destinations: ["d1"], unregistered: true, mine: true, sort: "size", order: "asc", size: "all", page: 3 })

    expect(presentedFields(one)).toStrictEqual([["sort", "size"], ["order", "asc"], ["size", "all"]])
  })

  it.each(["0", "-1", "1.5", " 2", "2x", "1e3", "01", "9999999999", "２"])("reads page %j as the first", (page) => {
    expect(listingQueryOf(new URLSearchParams({ page })).page).toBe(1)
  })
})

describe("the rows of a list", () => {
  it("is empty for no services, on the first page", () => {
    const found = listingOf([], query({ page: 9, destinations: ["gone"] }))

    expect([found.rows, found.total, found.page]).toStrictEqual([[], 0, 1])
    expect(found.choices.statuses.map((one) => one.count)).toStrictEqual(SERVICE_STATUSES.map(() => 0))
    expect(found.choices.destinations).toStrictEqual([{ name: "gone", label: "gone", count: 0 }])
    expect([found.choices.unregistered, found.choices.mine]).toStrictEqual([null, 0])
  })

  it("is split into pages with nothing lost and nothing twice", () => {
    const many = fc.uniqueArray(listed, { selector: (one) => one.id, minLength: 15, maxLength: 130 })
    fc.assert(fc.property(many, asked, fc.constantFrom(20 as const, 50 as const, 100 as const), (all, one, size) => {
      const whole = listingOf(all, { ...one, size: "all", page: 1 })
      const count = Math.max(1, Math.ceil(whole.total / size))
      const pages = Array.from({ length: count }, (_, index) => listingOf(all, { ...one, size, page: index + 1 }))

      expect(pages.flatMap((page) => idsOf(page.rows))).toStrictEqual(idsOf(whole.rows))
      for (const [index, page] of pages.entries()) {
        expect([page.page, page.total, page.perPage]).toStrictEqual([index + 1, whole.total, size])
        if (index < count - 1) expect(page.rows).toHaveLength(size)
      }
      // A page after the last one shows the last one.
      expect(listingOf(all, { ...one, size, page: count + 7 })).toStrictEqual(pages[count - 1])
    }))
  })

  it("is all on one page for all, whatever page the address names", () => {
    const all = Array.from({ length: 101 }, (_, index) => service({ id: `s${index}` }))

    const found = listingOf(all, query({ size: "all", page: 4 }))

    expect([found.rows.length, found.page, found.perPage]).toStrictEqual([101, 1, null])
  })

  it("does not depend on the order that the services are given in, and leaves them as they were", () => {
    fc.assert(fc.property(services, asked, (all, one) => {
      const before = idsOf(all)

      expect(idsOf(listingOf([...all].reverse(), one).rows)).toStrictEqual(idsOf(listingOf(all, one).rows))
      expect(idsOf(all)).toStrictEqual(before)
    }))
  })

  it.each(["restorable", "size", "growth"] as const)("puts a service with no %s last in both orders", (sort) => {
    const value = (one: ListedService) => sort === "restorable" ? one.restorableAt === null ? null : Date.parse(one.restorableAt) : sort === "size" ? one.totalBytes : one.growthBytes
    fc.assert(fc.property(services, fc.constantFrom("asc" as const, "desc" as const), (all, order) => {
      const values = listingOf(all, query({ sort, order, size: "all" })).rows.map(value)
      const held = values.filter((one) => one !== null)

      expect(values).toStrictEqual([...held.sort((a, b) => order === "asc" ? a - b : b - a), ...Array.from({ length: values.length - held.length }, () => null)])
    }))
  })

  it("puts the heaviest state first, and the lightest first when it is turned around", () => {
    fc.assert(fc.property(services, fc.constantFrom("asc" as const, "desc" as const), (all, order) => {
      const ranks = listingOf(all, query({ order, size: "all" })).rows.map((one) => statusRank(one.status))

      expect(ranks).toStrictEqual([...ranks].sort((a, b) => order === "desc" ? a - b : b - a))
    }))
  })

  it.each(LISTING_SORTS)("orders a tie of %s by name and then by id, in both orders", (sort) => {
    const all = [service({ id: "3", label: "b" }), service({ id: "2", label: "a" }), service({ id: "1", label: "b" })]
    // By name, the rows are no tie: only the two that have one name are.
    const expected = sort === "name" ? { asc: ["2", "1", "3"], desc: ["1", "3", "2"] } : { asc: ["2", "1", "3"], desc: ["2", "1", "3"] }

    for (const order of ["asc", "desc"] as const) expect(idsOf(listingOf(all, query({ sort, order })).rows)).toStrictEqual(expected[order])
  })

  it.each([
    ["abc", "ＡＢＣ"],
    ["ＡＢＣ", "abc"],
    ["アイ", "ｱｲ"],
    ["ガ", "ｶﾞ"],
    ["123", "１２３"],
    ["DB b", "my db　backup"],
  ])("finds by %j the name %j", (name, shown) => {
    expect(listingOf([service({ id: "1", label: shown })], query({ name })).total).toBe(1)
  })

  it("keeps a service that passes one condition of each group that has any", () => {
    const all = [
      service({ id: "1", status: "failure", destinations: [{ name: "d1", label: "A" }], mine: true }),
      service({ id: "2", status: "success", destinations: [{ name: "d2", label: "B" }] }),
      service({ id: "3", status: "failure", destinations: [{ name: "typed", label: null }] }),
      service({ id: "4", status: "ended" }),
    ]
    const found = (part: Partial<ListingQuery>) => idsOf(listingOf(all, query(part)).rows).sort()

    expect(found({ statuses: ["failure", "ended"] })).toStrictEqual(["1", "3", "4"])
    expect(found({ destinations: ["d1", "d2"] })).toStrictEqual(["1", "2"])
    expect(found({ destinations: ["d2"], unregistered: true })).toStrictEqual(["2", "3"])
    expect(found({ destinations: ["d2"], statuses: ["failure"] })).toStrictEqual([])
    expect(found({ mine: true, statuses: ["failure"] })).toStrictEqual(["1"])
    // A registered destination and an unregistered one are not the same by their names.
    expect(found({ destinations: ["typed"] })).toStrictEqual([])
    expect(found({ destinations: ["gone"] })).toStrictEqual([])
  })
})

describe("the choices of a list", () => {
  it("count beside each the services that it would list with the other groups as they are", () => {
    fc.assert(fc.property(services, asked, (all, one) => {
      const { choices } = listingOf(all, one)
      const totalOf = (part: Partial<ListingQuery>) => listingOf(all, { ...one, ...part }).total

      expect(choices.statuses.map((choice) => choice.status)).toStrictEqual([...SERVICE_STATUSES])
      for (const choice of choices.statuses) expect(choice.count).toBe(totalOf({ statuses: [choice.status] }))
      for (const choice of choices.destinations) expect(choice.count).toBe(totalOf({ destinations: [choice.name], unregistered: false }))
      if (choices.unregistered !== null) expect(choices.unregistered).toBe(totalOf({ destinations: [], unregistered: true }))
      expect(choices.mine).toBe(totalOf({ mine: true }))
    }), { numRuns: 300 })
  })

  it("offer each destination of a service once, and each that the address names", () => {
    fc.assert(fc.property(services, asked, (all, one) => {
      const { choices } = listingOf(all, one)
      const held = all.flatMap((each) => each.destinations).filter((each) => each.label !== null)

      expect(choices.destinations.map((each) => each.name).sort()).toStrictEqual([...new Set([...held.map((each) => each.name), ...one.destinations])].sort())
      for (const each of held) expect(choices.destinations).toContainEqual(expect.objectContaining({ name: each.name, label: each.label }))
    }))
  })

  it("offer the unregistered destinations only when a service has one or the address asks", () => {
    const registered = [service({ id: "1", destinations: [{ name: "d1", label: "A" }] })]
    const typed = [service({ id: "1", status: "success", destinations: [{ name: "typed", label: null }] })]

    expect(listingOf(registered, query()).choices.unregistered).toBeNull()
    expect(listingOf(registered, query({ unregistered: true })).choices.unregistered).toBe(0)
    // The other conditions change the count, and not whether the choice is there.
    expect(listingOf(typed, query({ statuses: ["failure"] })).choices.unregistered).toBe(0)
    expect(listingOf(typed, query()).choices.destinations).toStrictEqual([])
  })
})
