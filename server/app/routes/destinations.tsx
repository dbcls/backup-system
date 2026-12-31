import { requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { listDestinations } from "~/destinations/destinations.server"
import { priceListViews, pricesFor, unitPricesOf } from "~/destinations/read.server"
import { unregisteredUsage, usageByDestination } from "~/destinations/usage.server"
import { destinationPath, PriceNote, TypeTag, UnitPrice, Usage } from "~/destinations/views"
import { formatNumber, formatSize } from "~/format"
import { ButtonLink, Card, EmptyNotice, Lead, Page, PageHeading, SectionHeading, Table, Tag, Td, TextLink, Th, Tr } from "~/ui"

import type { Route } from "./+types/destinations"

/**
 * The destinations, for anybody who is signed in: an owner chooses one of
 * them for a policy, by its type, what is left of it, and its prices.
 *
 * **Only an administrator is told how many services use each one, and which
 * names runs have that nobody registered.** Both say something about the
 * services of other people.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const actor = await requireActor(request)
  const db = getDb()
  const [destinations, usage] = await Promise.all([listDestinations(db), usageByDestination(db)])
  const [prices, unregistered] = await Promise.all([
    pricesFor(db, destinations),
    actor.isAdmin ? unregisteredUsage(db) : Promise.resolve([]),
  ])
  return {
    isAdmin: actor.isAdmin,
    destinations: destinations.map((one) => {
      const used = usage.get(one.name)
      return {
        name: one.name,
        label: one.label,
        type: one.place.type,
        closed: one.closedAt !== null,
        usageBytes: used?.bytes ?? 0,
        capacityBytes: one.capacityBytes,
        services: actor.isAdmin ? used?.services ?? 0 : null,
        prices: unitPricesOf(one, used?.bytes ?? 0, prices),
      }
    }),
    rate: prices.rate,
    priceLists: priceListViews(prices),
    unregistered,
  }
}

export function meta() {
  return [{ title: "Destinations - Zuke" }]
}

export default function Destinations({ loaderData }: Route.ComponentProps) {
  const { isAdmin, destinations, rate, priceLists, unregistered } = loaderData

  return (
    <Page width="full">
      <Card>
        <div className="flex items-start justify-between gap-6">
          <PageHeading>Destinations</PageHeading>
          {isAdmin && <ButtonLink to="/destinations/new" kind="primary" size="md" icon="plus">保存先を登録</ButtonLink>}
        </div>
        {destinations.length === 0
          ? <div className="mt-3"><EmptyNotice>まだ登録されていません。</EmptyNotice></div>
          : (
              <div className="mt-5 flex flex-col gap-3">
                <Table caption="Destinations">
                  <thead>
                    <tr>
                      <Th>保存先</Th>
                      <Th>種類</Th>
                      <Th>使用量</Th>
                      <Th align="right">保存単価</Th>
                      <Th align="right">復元単価</Th>
                      {isAdmin && <Th align="right">サービス数</Th>}
                    </tr>
                  </thead>
                  <tbody>
                    {destinations.map((one) => (
                      <Tr key={one.name}>
                        <Td>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <TextLink to={destinationPath(one.name)}>{one.label}</TextLink>
                            {one.closed && <Tag>新規選択停止中</Tag>}
                          </span>
                        </Td>
                        <Td nowrap><TypeTag type={one.type} /></Td>
                        <Td nowrap><Usage usageBytes={one.usageBytes} capacityBytes={one.capacityBytes} /></Td>
                        <Td align="right"><UnitPrice yen={one.prices?.storageYenPerTibMonth ?? null} usd={one.prices?.usd?.storagePerGibMonth} per="month" /></Td>
                        <Td align="right"><UnitPrice yen={one.prices?.restoreYenPerTib ?? null} usd={one.prices?.usd?.restorePerGib} per="once" /></Td>
                        {one.services !== null && <Td align="right">{formatNumber(one.services)}</Td>}
                      </Tr>
                    ))}
                  </tbody>
                </Table>
                <PriceNote rate={rate} lists={priceLists} />
              </div>
            )}
      </Card>

      {unregistered.length > 0 && (
        <Card>
          <SectionHeading>未登録の保存先</SectionHeading>
          <div className="mt-2">
            <Lead>ホストの設定に直接書かれている保存先です。</Lead>
          </div>
          <div className="mt-3">
            <Table caption="未登録の保存先">
              <thead>
                <tr>
                  <Th>保存先</Th>
                  <Th>サービス</Th>
                  <Th align="right">使用量</Th>
                </tr>
              </thead>
              <tbody>
                {unregistered.map((one) => (
                  <Tr key={`${one.name}\n${one.serviceId}`}>
                    <Td>{one.name}</Td>
                    <Td><TextLink to={`/services/${one.serviceId}`}>{one.label}</TextLink></Td>
                    <Td align="right">{one.bytes !== null && formatSize(one.bytes)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
    </Page>
  )
}
