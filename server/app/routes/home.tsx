import { readActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { destinationLabels } from "~/destinations/destinations.server"
import { DestinationNames } from "~/destinations/views"
import { formatSignedSize, formatSize } from "~/format"
import { listServices } from "~/services/services.server"
import { dailyGrowth } from "~/services/sizes"
import { pairGrowths } from "~/services/sizes.server"
import { summariesOf } from "~/services/state.server"
import { statusRank } from "~/services/status"
import { ServiceStatusTag } from "~/services/status-view"
import { buttonClass, ButtonLink, Card, cn, Dash, EmptyNotice, ExternalLink, Icon, Instant, Lead, Page, PageHeading, Table, Td, TextLink, Th, Tr } from "~/ui"

import type { Route } from "./+types/home"

/**
 * The front page: the way to sign in for somebody who is not signed in, and
 * the services that the person may see for somebody who is. The services
 * with a problem come first, and services of one state are in the order of
 * their names.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const actor = await readActor(request)
  if (actor === null) return { services: null }
  const db = getDb()
  const now = new Date()
  const services = await listServices(db, actor)
  const [summaries, labels, growths] = await Promise.all([
    summariesOf(db, services),
    destinationLabels(db),
    pairGrowths(db, services.map((one) => one.id), now),
  ])
  const listed = services.map((one) => {
    const summary = summaries.get(one.id)
    return {
      id: one.id,
      label: one.label,
      status: summary?.status ?? "not-installed",
      restorableAt: summary?.restorableAt?.toISOString() ?? null,
      destinations: (summary?.destinations ?? []).map((name) => ({ name, label: labels.get(name) ?? null })),
      totalBytes: summary?.totalBytes ?? null,
      growthBytes: dailyGrowth(growths.get(one.id) ?? [], now),
      owners: one.owners.map((owner) => owner.accountName),
    }
  })
  listed.sort((a, b) => statusRank(a.status) - statusRank(b.status) || a.label.localeCompare(b.label, "ja") || (a.id < b.id ? -1 : 1))
  return { services: listed }
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { services } = loaderData

  if (services === null) return <SignIn />

  return (
    <Page>
      <Card>
        <div className="flex items-start justify-between gap-6">
          <PageHeading>サービス</PageHeading>
          <ButtonLink to="/services/new" kind="primary" icon="plus">サービスを登録</ButtonLink>
        </div>
        {services.length === 0
          ? (
              <div className="mt-3 flex flex-col gap-1">
                <EmptyNotice>表示できるサービスがありません。</EmptyNotice>
                <Lead>サービスを登録すると、ホストに導入する手順を表示します。ホストで scan した directory ごとに、写す間隔と保存先を選びます。</Lead>
              </div>
            )
          : (
              <div className="mt-5">
                <Table caption="サービスの一覧">
                  <thead>
                    <tr>
                      <Th>名前</Th>
                      <Th>状態</Th>
                      <Th>最後に成功した時刻</Th>
                      <Th>保存先</Th>
                      <Th align="right">合計の大きさ</Th>
                      <Th align="right">1 日に増える量</Th>
                      <Th>担当者</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {services.map((one) => (
                      <Tr key={one.id}>
                        <Td><TextLink to={`/services/${one.id}`}>{one.label}</TextLink></Td>
                        <Td nowrap><ServiceStatusTag status={one.status} /></Td>
                        <Td nowrap><Instant iso={one.restorableAt} /></Td>
                        <Td><DestinationNames items={one.destinations} /></Td>
                        <Td align="right">{one.totalBytes === null ? <Dash /> : formatSize(one.totalBytes)}</Td>
                        <Td align="right">{one.growthBytes === null ? <Dash /> : formatSignedSize(one.growthBytes)}</Td>
                        <Td>{one.owners.join("、")}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            )}
      </Card>
    </Page>
  )
}

/** Where the DDBJ account is explained, and made. */
const DDBJ_ACCOUNT_URL = "https://www.ddbj.nig.ac.jp/ddbj-account.html"

/** What somebody who is not signed in sees: one card in the middle of the screen, with the way to sign in. */
function SignIn() {
  return (
    <main id="main" className="flex flex-1 items-center justify-center px-page-gutter py-10">
      <div className="flex w-90 max-w-full flex-col items-center gap-7 rounded-card border border-border-soft bg-surface px-8 pt-9 pb-7 shadow-card">
        <h1 className="font-mono text-fs-h1 leading-none font-medium tracking-brand text-ink">Zuke</h1>
        <a href="/auth/login" className={cn(buttonClass("primary", "md"), "w-full")}>
          <Icon name="log-in" />
          <span className="text-trim-cap">DDBJ account でログイン</span>
        </a>
        <p className="text-fs-label"><ExternalLink href={DDBJ_ACCOUNT_URL}>DDBJ account とは</ExternalLink></p>
      </div>
    </main>
  )
}
