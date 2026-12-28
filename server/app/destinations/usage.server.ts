/**
 * How much each destination holds, worked out from the runs.
 *
 * **Nothing here is stored.** A run says how large the copy of its policy is
 * after it, and names the destination that it copied to. What a destination
 * holds is the sum, over every service, host, policy and destination name, of
 * the newest run that says both sizes.
 *
 * **The destination is part of the key.** A policy that was moved to another
 * destination still has its data at the one before, until an administrator
 * removes it there, so both destinations count it.
 *
 * **A service is at a destination as soon as one of its runs names it**, also
 * when no run said a size yet: a run that failed has none. Such a service has
 * no size, which is not a size of 0.
 */

import { eq, inArray, sql } from "drizzle-orm"

import type { Executor } from "~/db/client.server"
import { destination, run, service, serviceOwner } from "~/db/schema"

/** Every pair of a service and a destination name that a run has. */
const NAMED = sql`(
  select distinct service_id, destination from ${run} where destination is not null
) named`

/** The newest run that says both sizes, for every service, host, policy and destination name. */
const NEWEST = sql`(
  select distinct on (service_id, host, policy, destination)
    service_id, destination, current_bytes + history_bytes as bytes
  from ${run}
  where destination is not null and current_bytes is not null and history_bytes is not null
  order by service_id, host, policy, destination, started_at desc, id desc
) newest`

/** The services at the destination names, each with the sum of its sizes there, or null when no run said one. */
const SERVICES_AT = sql`
  ${NAMED} left join ${NEWEST} on newest.service_id = named.service_id and newest.destination = named.destination
`

export interface DestinationUsage {
  /** 0 when no run said a size. */
  bytes: number
  /** How many services have a run that names the destination. */
  services: number
}

/** What every destination name holds, the names that nobody registered included. */
export async function usageByDestination(db: Executor): Promise<Map<string, DestinationUsage>> {
  const answer = await db.execute<{ destination: string, bytes: string, services: string }>(sql`
    select named.destination, coalesce(sum(newest.bytes), 0) as bytes, count(distinct named.service_id) as services
    from ${SERVICES_AT}
    group by named.destination
  `)
  return new Map(answer.rows.map((row) => [row.destination, { bytes: Number(row.bytes), services: Number(row.services) }]))
}

export interface ServiceUsage {
  serviceId: string
  label: string
  endedAt: Date | null
  /** Null when no run of the service said a size at the destination. */
  bytes: number | null
}

async function servicesOf(db: Executor, ids: string[]): Promise<Map<string, { label: string, endedAt: Date | null }>> {
  if (ids.length === 0) return new Map()
  const rows = await db.select({ id: service.id, label: service.label, endedAt: service.endedAt }).from(service).where(inArray(service.id, ids))
  return new Map(rows.map((row) => [row.id, { label: row.label, endedAt: row.endedAt }]))
}

type Sized = Pick<ServiceUsage, "bytes" | "label" | "serviceId">

/** The largest first, the ones with no size last, and services of one size by their names. */
function bySize(a: Sized, b: Sized): number {
  return (b.bytes ?? -1) - (a.bytes ?? -1) || a.label.localeCompare(b.label, "ja") || (a.serviceId < b.serviceId ? -1 : 1)
}

function bytesOf(sum: string | null): number | null {
  return sum === null ? null : Number(sum)
}

/** What each service holds at one destination name, the largest first. */
export async function usageByService(db: Executor, name: string): Promise<ServiceUsage[]> {
  const answer = await db.execute<{ service_id: string, bytes: string | null }>(sql`
    select named.service_id, sum(newest.bytes) as bytes
    from ${SERVICES_AT}
    where named.destination = ${name}
    group by named.service_id
  `)
  const services = await servicesOf(db, answer.rows.map((row) => row.service_id))
  return answer.rows.flatMap((row) => {
    const found = services.get(row.service_id)
    return found === undefined ? [] : [{ serviceId: row.service_id, label: found.label, endedAt: found.endedAt, bytes: bytesOf(row.bytes) }]
  }).sort(bySize)
}

export interface UnregisteredUsage {
  name: string
  serviceId: string
  label: string
  /** Null when no run of the service said a size at the name. */
  bytes: number | null
}

/**
 * The destination names that runs have and nobody registered, with what each
 * service holds there. A host runs what its own configuration file says, and
 * an owner can write any name into it.
 */
export async function unregisteredUsage(db: Executor): Promise<UnregisteredUsage[]> {
  const answer = await db.execute<{ destination: string, service_id: string, bytes: string | null }>(sql`
    select named.destination, named.service_id, sum(newest.bytes) as bytes
    from ${SERVICES_AT}
    where not exists (select 1 from ${destination} where ${destination.name} = named.destination)
    group by named.destination, named.service_id
  `)
  const services = await servicesOf(db, [...new Set(answer.rows.map((row) => row.service_id))])
  return answer.rows.flatMap((row) => {
    const found = services.get(row.service_id)
    return found === undefined ? [] : [{ name: row.destination, serviceId: row.service_id, label: found.label, bytes: bytesOf(row.bytes) }]
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || bySize(a, b))
}

/** The ids of the services that the person is an owner of. */
export async function ownedServiceIds(db: Executor, sub: string): Promise<Set<string>> {
  const rows = await db.select({ id: serviceOwner.serviceId }).from(serviceOwner).where(eq(serviceOwner.keycloakSub, sub))
  return new Set(rows.map((row) => row.id))
}

export interface UsageForReader {
  /** The services that the reader may see. */
  services: ServiceUsage[]
  /** What the services that the reader may not see hold, as one number. Null for an administrator, who sees them all. */
  othersBytes: number | null
}

/**
 * What a reader is shown of the services at a destination.
 *
 * **Somebody who is not an administrator learns one number about the
 * services of other people**: their sum. Not their names, and not how many
 * there are. Anybody with an account can open the screens of the
 * destinations, and may see a service only as its owner.
 */
export function usageForReader(all: ServiceUsage[], reader: { isAdmin: boolean, owned: Set<string> }): UsageForReader {
  if (reader.isAdmin) return { services: all, othersBytes: null }
  const mine = all.filter((one) => reader.owned.has(one.serviceId))
  const others = all.filter((one) => !reader.owned.has(one.serviceId))
  return { services: mine, othersBytes: others.reduce((sum, one) => sum + (one.bytes ?? 0), 0) }
}
