import { data, redirect } from "react-router"

import { requireActor, requireAdmin } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { deleteDestination, findDestination, isInUse, setDestinationClosed } from "~/destinations/destinations.server"
import { placeOfService, TYPE_LABEL } from "~/destinations/names"
import { awsClassOf, awsPriceTable, type PriceStep } from "~/destinations/prices"
import { priceListViews, priceRegionOf, pricesFor, unitPricesOf } from "~/destinations/read.server"
import { ownedServiceIds, usageByService, usageForReader } from "~/destinations/usage.server"
import { PriceNote, TypeTag, UnitPrice, Usage } from "~/destinations/views"
import { formatDay, formatNumber, formatSize, formatUsd, formatYen } from "~/format"
import { lateServicesAt } from "~/services/services.server"
import { Breadcrumb, Button, ButtonLink, Callout, Card, ConfirmButton, Dash, EmptyNotice, Fact, Facts, Lead, Mono, Page, PageHeading, SectionHeading, Soft, StatusTag, Table, Tag, Td, TextLink, Th, Tr } from "~/ui"

import type { Route } from "./+types/destination"

/**
 * One destination, for anybody who is signed in: where it is, what it costs,
 * how to use it, and how much the services hold there.
 *
 * **Somebody who is not an administrator sees the services that they own, and
 * one number for all the others** (`usageForReader`).
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findDestination(db, params.name)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })

  const [all, prices, owned, used] = await Promise.all([
    usageByService(db, found.name),
    pricesFor(db, [found]),
    actor.isAdmin ? Promise.resolve(new Set<string>()) : ownedServiceIds(db, actor.sub),
    actor.isAdmin ? isInUse(db, found.name) : Promise.resolve(true),
  ])
  const usageBytes = all.reduce((sum, one) => sum + (one.bytes ?? 0), 0)
  const forReader = usageForReader(all, { isAdmin: actor.isAdmin, owned })
  const late = await lateServicesAt(db, found.name, forReader.services.flatMap((one) => one.endedAt === null ? [] : [one.serviceId]))
  const region = priceRegionOf(found)
  const storageClass = awsClassOf(found.place)
  const aws = region === null ? undefined : prices.aws.get(region)

  return {
    isAdmin: actor.isAdmin,
    destination: {
      name: found.name,
      label: found.label,
      place: found.place,
      servicePlace: placeOfService(found.place, "<サービスの id>"),
      capacityBytes: found.capacityBytes,
      usageBytes,
      description: found.description,
      closed: found.closedAt !== null,
      priceSource: found.prices.source,
    },
    prices: unitPricesOf(found, usageBytes, prices),
    priceTable: aws === undefined || storageClass === null ? null : awsPriceTable(aws.prices, storageClass, prices.rate.yenPerUsd),
    rate: prices.rate,
    priceLists: priceListViews(prices),
    services: forReader.services.map((one) => ({
      id: one.serviceId,
      label: one.label,
      bytes: one.bytes,
      endedAt: one.endedAt?.toISOString() ?? null,
      /** A run that copies here arrived after the service ended. */
      late: late.has(one.serviceId),
    })),
    othersBytes: forReader.othersBytes,
    /** Only a destination that no run names can be deleted. */
    deletable: actor.isAdmin && !used,
  }
}

const SAID = {
  closed: { status: 200, ok: true, message: "新しく選べない保存先にしました。" },
  reopened: { status: 200, ok: true, message: "選べる保存先に戻しました。" },
  already: { status: 409, ok: false, message: "この保存先は、すでにその状態です。" },
  used: { status: 409, ok: false, message: "実行の結果が届いている保存先と、サービスの調整した内容のポリシーが指している保存先は、削除できません。" },
} as const

function said(key: keyof typeof SAID) {
  return data({ ok: SAID[key].ok, message: SAID[key].message }, { status: SAID[key].status })
}

/** What an administrator does to a destination from its screen: closing it to new policies, opening it again, deleting it. */
export async function action({ request, params }: Route.ActionArgs) {
  const actor = await requireAdmin(request)
  const db = getDb()
  const form = await request.formData()
  const intent = form.get("intent")
  const gone = () => new Response(null, { status: 404, statusText: "Not Found" })

  if (intent === "close" || intent === "reopen") {
    const outcome = await setDestinationClosed(db, actor, params.name, intent === "close")
    if (outcome === "absent") throw gone()
    return said(outcome === "already" ? "already" : intent === "close" ? "closed" : "reopened")
  }
  if (intent === "delete") {
    const outcome = await deleteDestination(db, actor, params.name)
    if (outcome === "absent") throw gone()
    return outcome === "used" ? said("used") : redirect("/destinations")
  }
  throw new Response(null, { status: 400, statusText: "Bad Request" })
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${loaderData.destination.label} - Zuke` }]
}

function stepRange(step: PriceStep): string {
  if (step.fromBytes === 0 && step.toBytes === null) return "全ての量"
  if (step.toBytes === null) return `${formatSize(step.fromBytes)} から`
  return step.fromBytes === 0 ? `${formatSize(step.toBytes)} まで` : `${formatSize(step.fromBytes)} から ${formatSize(step.toBytes)} まで`
}

function StepRows({ name, steps, per }: { name: string, steps: PriceStep[], per: "month" | "once" }) {
  const unit = per === "month" ? "/月" : ""
  return (
    <>
      {steps.map((step, index) => (
        <Tr key={step.fromBytes}>
          <Td nowrap>{index === 0 ? name : ""}</Td>
          <Td nowrap>{steps.length === 1 ? <Dash /> : stepRange(step)}</Td>
          <Td align="right">{`${formatYen(step.yenPerTib)} 円/TiB${unit}`}</Td>
          <Td align="right"><Soft>{`${formatUsd(step.usdPerGib)} USD/GB${unit}`}</Soft></Td>
        </Tr>
      ))}
    </>
  )
}

export default function Destination({ loaderData, actionData }: Route.ComponentProps) {
  const { isAdmin, destination, prices, priceTable, rate, priceLists, services, othersBytes, deletable } = loaderData
  const { place } = destination
  const [list] = priceLists

  return (
    <Page>
      <Breadcrumb items={[{ label: "保存先", to: "/destinations" }, { label: destination.label }]} />

      {actionData !== undefined && (
        <Callout tone={actionData.ok ? "ok" : "critical"} role={actionData.ok ? "status" : "alert"}>{actionData.message}</Callout>
      )}

      <Card>
        <div className="flex items-start justify-between gap-6">
          <div className="flex flex-wrap items-center gap-3">
            <PageHeading>{destination.label}</PageHeading>
            <TypeTag type={place.type} />
            {destination.closed && <Tag>新しく選べない</Tag>}
          </div>
          {isAdmin && <ButtonLink to={`/destinations/${destination.name}/edit`} icon="pencil">編集</ButtonLink>}
        </div>
        {destination.closed && (
          <div className="mt-3">
            <Lead>担当者は、ポリシーの調整で、この保存先を新しく選べません。すでに写しているポリシーは、そのまま写し続けます。</Lead>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-2 items-start gap-4">
        <Card>
          <SectionHeading>接続先</SectionHeading>
          <div className="mt-3">
            <Facts>
              <Fact name="名前"><Mono>{destination.name}</Mono></Fact>
              <Fact name="種類">
                {TYPE_LABEL[place.type]}
                {" ("}
                <Mono>{place.type}</Mono>
                )
              </Fact>
              {place.type === "s3" && (
                <>
                  <Fact name="endpoint"><Mono>{place.endpoint}</Mono></Fact>
                  <Fact name="bucket"><Mono>{place.bucket}</Mono></Fact>
                  <Fact name="prefix">{place.prefix === null ? <Dash /> : <Mono>{place.prefix}</Mono>}</Fact>
                  <Fact name="region">{place.region === null ? <Dash /> : <Mono>{place.region}</Mono>}</Fact>
                  <Fact name="storage class">{place.storageClass === null ? <Dash /> : <Mono>{place.storageClass}</Mono>}</Fact>
                </>
              )}
              {place.type === "remote" && <Fact name="host"><Mono>{place.host}</Mono></Fact>}
              {place.type !== "s3" && <Fact name="path"><Mono>{place.path}</Mono></Fact>}
              <Fact name="サービスの置き場"><Mono>{destination.servicePlace}</Mono></Fact>
            </Facts>
          </div>
        </Card>

        <Card>
          <SectionHeading>容量と単価</SectionHeading>
          <div className="mt-3">
            <Facts>
              <Fact name="使用量と容量"><Usage usageBytes={destination.usageBytes} capacityBytes={destination.capacityBytes} /></Fact>
              <Fact name="保存の単価"><UnitPrice yen={prices?.storageYenPerTibMonth ?? null} usd={prices?.usd?.storagePerGibMonth} per="month" /></Fact>
              <Fact name="戻すときの単価"><UnitPrice yen={prices?.restoreYenPerTib ?? null} usd={prices?.usd?.restorePerGib} per="once" /></Fact>
              <Fact name="単価の決め方">
                {destination.priceSource === "manual"
                  ? "管理者が入力"
                  : list === undefined || list.publishedAt === null
                    ? "AWS の price list から取得 (まだ取得できていないので、既定の値)"
                    : `AWS の price list から取得 (${formatDay(list.publishedAt)} の版)`}
              </Fact>
            </Facts>
          </div>
        </Card>
      </div>

      {priceTable !== null && (
        <Card>
          <SectionHeading>AWS の price list から読んだ単価</SectionHeading>
          <div className="mt-2">
            <Lead>保存の単価は、この保存先の合計の使用量が入る段の単価です。戻すときの単価は、取り出しの単価と、AWS の外への転送の最初の段の単価の合計です。</Lead>
          </div>
          <div className="mt-3 flex flex-col gap-3">
            <Table caption="AWS の price list から読んだ単価">
              <thead>
                <tr>
                  <Th>単価</Th>
                  <Th>量</Th>
                  <Th align="right">円</Th>
                  <Th align="right">price list の値</Th>
                </tr>
              </thead>
              <tbody>
                <StepRows name="保存" steps={priceTable.storage} per="month" />
                <Tr>
                  <Td nowrap>取り出し</Td>
                  <Td><Dash /></Td>
                  <Td align="right">{`${formatYen(priceTable.retrieval.yenPerTib)} 円/TiB`}</Td>
                  <Td align="right"><Soft>{`${formatUsd(priceTable.retrieval.usdPerGib)} USD/GB`}</Soft></Td>
                </Tr>
                <StepRows name="AWS の外への転送" steps={priceTable.transferOut} per="once" />
                <Tr>
                  <Td nowrap>request (PUT・COPY・LIST)</Td>
                  <Td><Dash /></Td>
                  <Td align="right">{`${formatYen(priceTable.write.yenPer1000)} 円/1,000 回`}</Td>
                  <Td align="right"><Soft>{`${formatUsd(priceTable.write.usdPer1000)} USD/1,000 回`}</Soft></Td>
                </Tr>
                <Tr>
                  <Td nowrap>request (GET)</Td>
                  <Td><Dash /></Td>
                  <Td align="right">{`${formatYen(priceTable.read.yenPer1000)} 円/1,000 回`}</Td>
                  <Td align="right"><Soft>{`${formatUsd(priceTable.read.usdPer1000)} USD/1,000 回`}</Soft></Td>
                </Tr>
              </tbody>
            </Table>
            {priceTable.minStorageDays > 0 && (
              <p className="text-fs-body-sm leading-relaxed text-ink-mid">
                {`最低の保存期間は ${formatNumber(priceTable.minStorageDays)} 日です。${formatNumber(priceTable.minStorageDays)} 日より早く消すか上書きした object には、残りの期間の保存の料金がかかります。`}
              </p>
            )}
            <PriceNote rate={rate} lists={priceLists} />
          </div>
        </Card>
      )}

      <div className="grid grid-cols-2 items-start gap-4">
        <Card>
          <SectionHeading>使い方の説明</SectionHeading>
          <div className="mt-3">
            {destination.description === ""
              ? <EmptyNotice>使い方の説明は、書かれていません。</EmptyNotice>
              : <p className="text-fs-body-sm leading-relaxed break-words whitespace-pre-wrap text-ink">{destination.description}</p>}
          </div>
        </Card>

        <Card>
          <SectionHeading>サービスごとの使用量</SectionHeading>
          <div className="mt-3">
            {services.length === 0 && (othersBytes === null || othersBytes === 0)
              ? <EmptyNotice>この保存先に写しているサービスは、ありません。</EmptyNotice>
              : (
                  <Table caption="サービスごとの使用量">
                    <thead>
                      <tr>
                        <Th>サービス</Th>
                        <Th align="right">使用量</Th>
                        <Th>終了にした日</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {services.map((one) => (
                        <Tr key={one.id}>
                          <Td>
                            <span className="inline-flex flex-wrap items-center gap-2">
                              <TextLink to={`/services/${one.id}`}>{one.label}</TextLink>
                              {one.endedAt !== null && <Tag>終了</Tag>}
                              {one.late && <StatusTag tone="warning" mark="alert">終了の後に、実行が届いた</StatusTag>}
                            </span>
                          </Td>
                          <Td align="right">{one.bytes === null ? <Dash /> : formatSize(one.bytes)}</Td>
                          <Td nowrap>{one.endedAt === null ? <Dash /> : formatDay(one.endedAt)}</Td>
                        </Tr>
                      ))}
                      {othersBytes !== null && othersBytes > 0 && (
                        <Tr>
                          <Td>他のサービス</Td>
                          <Td align="right">{formatSize(othersBytes)}</Td>
                          <Td />
                        </Tr>
                      )}
                    </tbody>
                  </Table>
                )}
          </div>
        </Card>
      </div>

      {isAdmin && (
        <Card>
          <SectionHeading>保存先を使うかどうか</SectionHeading>
          <div className="mt-3 flex flex-col gap-4">
            <div className="flex flex-col items-start gap-2">
              <Lead>
                {destination.closed
                  ? "選べる保存先に戻すと、担当者が、ポリシーの調整で、この保存先を選べるようになります。"
                  : "新しく選べなくすると、担当者が、ポリシーの調整で、この保存先を選べなくなります。すでに写しているポリシーは、そのまま写し続けます。"}
              </Lead>
              <form method="post">
                {destination.closed
                  ? <Button name="intent" value="reopen" icon="undo">新規の選択を再開</Button>
                  : <Button name="intent" value="close" icon="ban">新規の選択を停止</Button>}
              </form>
            </div>
            <div className="flex flex-col items-start gap-2 border-t border-brand-soft pt-4">
              <Lead>削除できるのは、実行の結果が 1 つも届いておらず、どのサービスの調整した内容も指していない保存先だけです。名前を間違えて登録したときに使います。</Lead>
              {deletable
                ? (
                    <ConfirmButton label="保存先を削除" icon="trash" title={`${destination.label} を削除しますか`} confirm="削除" fields={{ intent: "delete" }}>
                      削除した保存先は、一覧から消えます。同じ名前で、登録し直せます。
                    </ConfirmButton>
                  )
                : <Button kind="danger" icon="trash" disabled>保存先を削除</Button>}
            </div>
          </div>
        </Card>
      )}
    </Page>
  )
}
