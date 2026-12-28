import { Outlet } from "react-router"

import { getDb } from "~/db/client.server"
import { seenService } from "~/services/access.server"
import { summariesOf } from "~/services/state.server"
import { ServiceStatusTag } from "~/services/status-view"
import { Breadcrumb, Card, Mono, Page, PageHeading, type TabItem, Tabs } from "~/ui"

import type { Route } from "./+types/service"

/**
 * The frame of the screens of one service: its name, its state, and the tabs
 * of the screens that the reader may open. To somebody who may not see the
 * service, the address responds as an address of no service does.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const summary = (await summariesOf(getDb(), [service])).get(service.id)
  return {
    service: { id: service.id, label: service.label, backup: service.backup, mine: service.mine },
    status: summary?.status ?? "not-installed",
  }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${loaderData.service.label} - Zuke` }]
}

/**
 * What the reader may open. An owner changes the service; an administrator
 * who is not an owner reads it. A service that is not backed up has nothing on
 * a host.
 */
function tabsOf(service: { id: string, backup: boolean, mine: boolean }): TabItem[] {
  const under = `/services/${service.id}`
  return [
    { label: "概要", to: under, end: true },
    ...(service.backup ? [{ label: "実行の履歴", to: `${under}/runs` }] : []),
    ...(service.backup && service.mine ? [{ label: "ポリシーの調整", to: `${under}/plan` }] : []),
    ...(service.backup ? [{ label: "ホストへの導入", to: `${under}/setup` }] : []),
    ...(service.mine ? [{ label: "設定", to: `${under}/settings` }] : []),
  ]
}

export default function Service({ loaderData }: Route.ComponentProps) {
  const { service, status } = loaderData

  return (
    <Page>
      <Breadcrumb items={[{ label: "サービス", to: "/" }, { label: service.label }]} />
      <Card padding="none">
        <div className="px-6 pt-6">
          <div className="flex flex-wrap items-center gap-3">
            <PageHeading>{service.label}</PageHeading>
            <ServiceStatusTag status={status} />
          </div>
          <div className="mt-2 text-fs-body-sm text-ink-soft"><Mono>{service.id}</Mono></div>
        </div>
        <div className="mt-4 border-t border-border-soft px-3">
          <Tabs label={`${service.label} の画面`} items={tabsOf(service)} />
        </div>
      </Card>
      <Outlet />
    </Page>
  )
}
