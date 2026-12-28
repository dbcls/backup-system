import { requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { listDestinations } from "~/destinations/destinations.server"
import { priceListViews, pricesFor, unitPricesOf } from "~/destinations/read.server"
import { unregisteredUsage, usageByDestination } from "~/destinations/usage.server"
import { destinationPath, PriceNote, TypeTag, UnitPrice, Usage } from "~/destinations/views"
import { formatNumber, formatSize } from "~/format"
import { ButtonLink, Card, Dash, EmptyNotice, Lead, Mono, Page, PageHeading, SectionHeading, Table, Tag, Td, TextLink, Th, Tr } from "~/ui"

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
  return [{ title: "保存先 - Zuke" }]
}

export default function Destinations({ loaderData }: Route.ComponentProps) {
  const { isAdmin, destinations, rate, priceLists, unregistered } = loaderData

  return (
    <Page>
      <Card>
        <div className="flex items-start justify-between gap-6">
          <PageHeading>保存先</PageHeading>
          {isAdmin && <ButtonLink to="/destinations/new" kind="primary" icon="plus">保存先を登録する</ButtonLink>}
        </div>
        <div className="mt-3">
          <Lead>管理者が登録した保存先です。担当者は、ポリシーの調整で、この一覧から保存先を選びます。使用量は、全てのサービスの合計です。</Lead>
        </div>
        {destinations.length === 0
          ? <div className="mt-3"><EmptyNotice>保存先は、まだ登録されていません。</EmptyNotice></div>
          : (
              <div className="mt-5 flex flex-col gap-3">
                <Table caption="保存先の一覧">
                  <thead>
                    <tr>
                      <Th>名前</Th>
                      <Th>種類</Th>
                      <Th>使用量と容量</Th>
                      <Th align="right">保存の単価</Th>
                      <Th align="right">戻すときの単価</Th>
                      {isAdmin && <Th align="right">サービス</Th>}
                    </tr>
                  </thead>
                  <tbody>
                    {destinations.map((one) => (
                      <Tr key={one.name}>
                        <Td>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <TextLink to={destinationPath(one.name)}>{one.label}</TextLink>
                            {one.closed && <Tag>新しく選べない</Tag>}
                          </span>
                          <span className="mt-0.5 block text-fs-label text-ink-soft"><Mono>{one.name}</Mono></span>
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
          <SectionHeading>登録されていない保存先</SectionHeading>
          <div className="mt-2">
            <Lead>ホストの実行の設定に書いてあるが、登録されていない名前です。担当者が、実行の設定を手で書き換えると起きます。</Lead>
          </div>
          <div className="mt-3">
            <Table caption="登録されていない保存先">
              <thead>
                <tr>
                  <Th>実行の設定の名前</Th>
                  <Th>サービス</Th>
                  <Th align="right">使用量</Th>
                </tr>
              </thead>
              <tbody>
                {unregistered.map((one) => (
                  <Tr key={`${one.name}\n${one.serviceId}`}>
                    <Td><Mono>{one.name}</Mono></Td>
                    <Td><TextLink to={`/services/${one.serviceId}`}>{one.label}</TextLink></Td>
                    <Td align="right">{one.bytes === null ? <Dash /> : formatSize(one.bytes)}</Td>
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
