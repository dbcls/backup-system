import { Link } from "react-router"

import { readActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { formatInstant } from "~/format"
import { listServices } from "~/services/services.server"

import type { Route } from "./+types/home"

/**
 * The front page: what the Zuke server is for somebody who is not signed in,
 * and the services that the person may see for somebody who is.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const actor = await readActor(request)
  if (actor === null) return { services: null }
  const services = await listServices(getDb(), actor)
  return {
    services: services.map((one) => ({
      id: one.id,
      label: one.label,
      backup: one.backup,
      ended: one.endedAt !== null,
      createdAt: one.createdAt.toISOString(),
      owners: one.owners.map((owner) => owner.accountName),
    })),
  }
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { services } = loaderData

  if (services === null) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <h1 className="mb-4 text-2xl font-bold">Zuke</h1>
        <p className="mb-4">サービスのデータを、外部の保存先に写して管理します。</p>
        <a className="underline" href="/auth/login">DDBJ account でログインする</a>
      </main>
    )
  }

  return (
    <main className="mx-auto max-w-5xl p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-bold">サービス</h1>
        <Link className="rounded border px-3 py-1" to="/services/new">サービスを登録する</Link>
      </div>
      {services.length === 0
        ? <p>表示できるサービスがありません。</p>
        : (
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b">
                  <th className="p-2">名前</th>
                  <th className="p-2">担当者</th>
                  <th className="p-2">登録した日時</th>
                  <th className="p-2">備考</th>
                </tr>
              </thead>
              <tbody>
                {services.map((one) => (
                  <tr key={one.id} className="border-b">
                    <td className="p-2"><Link className="underline" to={`/services/${one.id}`}>{one.label}</Link></td>
                    <td className="p-2">{one.owners.join("、")}</td>
                    <td className="p-2">{formatInstant(one.createdAt)}</td>
                    <td className="p-2">{one.ended ? "終了" : one.backup ? "" : "backup しない"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
    </main>
  )
}
