import { Outlet } from "react-router"

import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { failureOf } from "~/failure.server"
import { differingHosts } from "~/plan/copies.server"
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
  const db = getDb()
  const [summaries, differing] = await Promise.all([
    summariesOf(db, [service]),
    // The frame is around every screen of the service, the ones that repair a plan among them:
    // a plan that no file can be made from costs the mark, and not the screens.
    differingHosts(db, service, loadConfig(process.env).publicUrl).catch((error: unknown) => {
      console.error("comparing the copies of the configuration files", failureOf(error))
      return []
    }),
  ])
  return {
    service: { id: service.id, label: service.label, backup: service.backup, mine: service.mine },
    status: summaries.get(service.id)?.status ?? "not-installed",
    /** How many hosts run something else than the plan says. */
    differing: differing.length,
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
function tabsOf(service: { id: string, backup: boolean, mine: boolean }, differing: number): TabItem[] {
  const under = `/services/${service.id}`
  return [
    { label: "概要", to: under, end: true },
    ...(service.backup ? [{ label: "実行の履歴", to: `${under}/runs` }] : []),
    ...(service.backup && service.mine ? [{ label: "ポリシーの調整", to: `${under}/plan` }] : []),
    ...(service.backup
      ? [{ label: "ホストへの導入", to: `${under}/setup`, ...(differing > 0 ? { mark: "実行の設定が、調整した内容と違うホストがあります" } : {}) }]
      : []),
    ...(service.mine ? [{ label: "設定", to: `${under}/settings` }] : []),
  ]
}

export default function Service({ loaderData }: Route.ComponentProps) {
  const { service, status, differing } = loaderData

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
          <Tabs label={`${service.label} の画面`} items={tabsOf(service, differing)} />
        </div>
      </Card>
      <Outlet />
    </Page>
  )
}
