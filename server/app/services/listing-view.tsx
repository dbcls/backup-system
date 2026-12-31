import { type SubmitEvent, useEffect, useRef } from "react"

import { DestinationNames } from "~/destinations/views"
import { formatSignedSize, formatSize } from "~/format"
import { Chooser, type Condition, Conditions, EmptyNotice, Icon, Instant, Pager, RefineChoice, RefinedList, RefineGroup, Table, Td, TextLink, Th, toggled, Tr, useAsked } from "~/ui"

import {
  FIRST_ORDER,
  type Listing,
  LISTING_SIZES,
  LISTING_SORTS,
  listingPath,
  type ListingQuery,
  listingQueryOf,
  type ListingSort,
  MAX_SEARCH,
  PLAIN_LISTING,
  searchText,
} from "./listing"
import type { ServiceStatus } from "./status"
import { SERVICE_STATUS, ServiceStatusTag } from "./status-view"

const SORT_LABEL: Record<ListingSort, string> = {
  status: "状態",
  name: "サービス名",
  restorable: "最終成功",
  size: "サイズ",
  growth: "増加量/日",
}

const UNREGISTERED = "未登録の保存先"
const MINE = "自分のサービスだけ"

/** The conditions of a query, each with the address of the list without it. */
function conditionsOf(query: ListingQuery, listing: Listing): Condition[] {
  const without = (over: Partial<ListingQuery>) => listingPath({ ...query, ...over, page: 1 })
  const labels = new Map(listing.choices.destinations.map((one) => [one.name, one.label]))
  return [
    ...(query.name === "" ? [] : [{ about: "サービス名", value: query.name, without: without({ name: "" }) }]),
    ...query.statuses.map((status) => ({ about: "状態", value: SERVICE_STATUS[status].label, without: without({ statuses: toggled(query.statuses, status) }) })),
    ...query.destinations.map((name) => ({ about: "保存先", value: labels.get(name) ?? name, without: without({ destinations: toggled(query.destinations, name) }) })),
    ...(query.unregistered ? [{ about: "保存先", value: UNREGISTERED, without: without({ unregistered: false }) }] : []),
    ...(query.mine ? [{ about: "担当", value: MINE, without: without({ mine: false }) }] : []),
  ]
}

/** The box that a name is searched with. It follows the address. */
function SearchBox({ name }: { name: string }) {
  const box = useRef<HTMLInputElement>(null)
  const followed = useRef(name)
  useEffect(() => {
    const input = box.current
    // What is typed and not sent stays. The text of the address before is no such text, even with the cursor in the box.
    if (input !== null && (input !== document.activeElement || searchText(input.value) === followed.current)) input.value = name
    followed.current = name
  }, [name])
  return (
    <div className="flex h-box items-center rounded-pill bg-brand-soft pr-1 pl-4 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-brand">
      <input
        ref={box}
        type="search"
        name="name"
        defaultValue={name}
        maxLength={MAX_SEARCH}
        aria-label="サービス名"
        placeholder="サービス名"
        className="min-w-0 flex-1 bg-transparent text-fs-body-sm text-ink focus-visible:shadow-none"
      />
      <button aria-label="検索" title="検索" className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-pill bg-brand text-white transition-colors hover:bg-brand-deep">
        <Icon name="search" />
      </button>
    </div>
  )
}

interface PaneProps {
  query: ListingQuery
  listing: Listing
  /** An administrator sees the services of everybody, and can ask for their own. */
  isAdmin: boolean
  conditions: Condition[]
  ask: (query: ListingQuery) => void
}

function Pane({ query, listing, isAdmin, conditions, ask }: PaneProps) {
  const form = useRef<HTMLFormElement>(null)
  // What is typed into the box goes with every other choice, so that it is not lost.
  const go = (over: Partial<ListingQuery>) => {
    const typed = form.current === null ? null : new FormData(form.current).get("name")
    ask({ ...query, name: typeof typed === "string" ? searchText(typed) : query.name, ...over, page: 1 })
  }
  const { choices } = listing

  return (
    <form
      ref={form}
      method="get"
      action="/"
      className="flex flex-col gap-4.5"
      onSubmit={(event: SubmitEvent) => {
        event.preventDefault()
        go({})
      }}
    >
      <SearchBox name={query.name} />
      <Conditions items={conditions} clear={listingPath({ ...PLAIN_LISTING, sort: query.sort, order: query.order, size: query.size })} />
      <RefineGroup label="状態">
        {choices.statuses.map(({ status, count }) => (
          <RefineChoice key={status} name="status" value={status} checked={query.statuses.includes(status)} count={count} onChange={() => { go({ statuses: toggled<ServiceStatus>(query.statuses, status) }) }}>
            <ServiceStatusTag status={status} />
          </RefineChoice>
        ))}
      </RefineGroup>
      {(choices.destinations.length > 0 || choices.unregistered !== null) && (
        <RefineGroup label="保存先">
          {choices.destinations.map(({ name, label, count }) => (
            <RefineChoice key={name} name="destination" value={name} checked={query.destinations.includes(name)} count={count} onChange={() => { go({ destinations: toggled(query.destinations, name) }) }}>
              {label}
            </RefineChoice>
          ))}
          {choices.unregistered !== null && (
            <RefineChoice name="unregistered" value="1" checked={query.unregistered} count={choices.unregistered} onChange={() => { go({ unregistered: !query.unregistered }) }}>
              {UNREGISTERED}
            </RefineChoice>
          )}
        </RefineGroup>
      )}
      {isAdmin && (
        <RefineGroup label="担当">
          <RefineChoice name="mine" value="1" checked={query.mine} count={choices.mine} onChange={() => { go({ mine: !query.mine }) }}>
            {MINE}
          </RefineChoice>
        </RefineGroup>
      )}
    </form>
  )
}

function Tools({ query }: { query: ListingQuery }) {
  const at = (over: Partial<ListingQuery>) => listingPath({ ...query, ...over, page: 1 })
  const turned = query.order === "asc" ? "desc" : "asc"
  return (
    <>
      <Chooser
        label="並び替え"
        options={LISTING_SORTS.map((sort) => ({ label: SORT_LABEL[sort], to: at({ sort, order: FIRST_ORDER[sort] }), chosen: sort === query.sort }))}
        beside={{ icon: query.order === "asc" ? "sort-asc" : "sort-desc", label: turned === "asc" ? "昇順に変更" : "降順に変更", to: at({ order: turned }) }}
      />
      <Chooser
        label="表示件数"
        options={LISTING_SIZES.map((size) => ({ label: size === "all" ? "全て" : String(size), to: at({ size }), chosen: size === query.size }))}
      />
    </>
  )
}

interface ServiceListingProps {
  query: ListingQuery
  listing: Listing
  isAdmin: boolean
}

/** The services that the reader may see: the conditions on the left, and the table beside them. */
export function ServiceListing({ query: listed, listing, isAdmin }: ServiceListingProps) {
  const { shown: query, ask, busy } = useAsked(listed, { screen: "/", pathOf: listingPath, queryOf: listingQueryOf })
  const conditions = conditionsOf(query, listing)
  const pages = <Pager page={listing.page} perPage={listing.perPage} total={listing.total} at={(page) => listingPath({ ...query, page })} />

  return (
    <RefinedList
      pane={<Pane query={query} listing={listing} isAdmin={isAdmin} conditions={conditions} ask={ask} />}
      conditions={conditions.length}
      tools={(
        <>
          <Tools query={query} />
          {pages}
        </>
      )}
      pages={pages}
      busy={busy}
    >
      <Table caption="Services">
        <thead>
          <tr>
            <Th>サービス名</Th>
            <Th>状態</Th>
            <Th>最終成功</Th>
            <Th>保存先</Th>
            <Th align="right">サイズ</Th>
            <Th align="right">増加量/日</Th>
          </tr>
        </thead>
        <tbody>
          {listing.rows.map((one) => (
            <Tr key={one.id}>
              <Td><TextLink to={`/services/${one.id}`}>{one.label}</TextLink></Td>
              <Td nowrap><ServiceStatusTag status={one.status} /></Td>
              <Td nowrap>{one.restorableAt !== null && <Instant iso={one.restorableAt} />}</Td>
              <Td><DestinationNames items={one.destinations} /></Td>
              <Td align="right">{one.totalBytes !== null && formatSize(one.totalBytes)}</Td>
              <Td align="right">{one.growthBytes !== null && formatSignedSize(one.growthBytes)}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      {listing.rows.length === 0 && <EmptyNotice>条件に合うサービスはありません。</EmptyNotice>}
    </RefinedList>
  )
}
