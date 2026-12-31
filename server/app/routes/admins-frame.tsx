import { Outlet } from "react-router"

import { requireAdmin } from "~/auth/actor.server"
import { Card, Page, PageHeading, Tabs } from "~/ui"

import type { Route } from "./+types/admins-frame"

/**
 * The frame of the screens that only an administrator opens: the name of the
 * part, and its screens as tabs. Each screen under it asks for an
 * administrator itself too.
 */
export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request)
  return null
}

const TABS = [
  { label: "管理者", to: "/admins", end: true },
  { label: "通知先", to: "/admins/notifications" },
  { label: "操作履歴", to: "/admins/events" },
]

export default function AdminsFrame() {
  return (
    <Page>
      <Card padding="none">
        <div className="px-6 pt-6">
          <PageHeading>Admin</PageHeading>
        </div>
        <div className="mt-4 border-t border-border-soft px-3">
          <Tabs label="Admin の画面" items={TABS} />
        </div>
      </Card>
      <Outlet />
    </Page>
  )
}
