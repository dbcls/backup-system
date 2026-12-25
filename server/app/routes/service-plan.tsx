import { Link } from "react-router"

import { requireActor } from "~/auth/actor.server"
import { getDb } from "~/db/client.server"
import { formatInstant, formatNumber } from "~/format"
import { directoriesUnder, findService, scansOf } from "~/services/services.server"

import type { Route } from "./+types/service-plan"

/** The path of the scanned directory itself in a scan result. */
const ROOT = "."

/** The directories that the page shows under one scanned directory: the largest ones. */
const DIRECTORIES_SHOWN = 100

/**
 * The page that `zuke scan` sends the owner to: the scan results of the
 * service, with the directories directly under each scanned directory.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findService(db, actor, params.id)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })

  const scans = await scansOf(db, found.id)
  return {
    service: { id: found.id, label: found.label },
    scans: await Promise.all(scans.map(async (one) => ({
      ...one,
      scannedAt: one.scannedAt.toISOString(),
      under: await directoriesUnder(db, one.id, ROOT, DIRECTORIES_SHOWN),
    }))),
  }
}

export default function ServicePlan({ loaderData }: Route.ComponentProps) {
  const { service, scans } = loaderData

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 p-6">
      <div>
        <p className="text-sm">
          <Link className="underline" to="/">サービス</Link>
          {" / "}
          <Link className="underline" to={`/services/${service.id}`}>{service.label}</Link>
        </p>
        <h1 className="text-2xl font-bold">directory ごとの大きさ</h1>
      </div>
      {scans.length === 0 && <p>scan の結果は、まだ届いていません。ホストで zuke scan を実行してください。</p>}
      {scans.map((one) => (
        <section key={one.id} className="flex flex-col gap-2">
          <h2 className="text-xl font-bold">
            {one.host}
            {" "}
            <span className="font-mono text-base">{one.root}</span>
          </h2>
          <p className="text-sm">
            {`${formatInstant(one.scannedAt)} に scan。ファイル ${formatNumber(one.files)} 個、${formatNumber(one.size)} byte。`}
            {one.unreadable > 0 && `読めなかった directory とファイルが ${formatNumber(one.unreadable)} 個あり、大きさは実際より小さいことがあります。`}
          </p>
          {one.under.total > one.under.directories.length && (
            <p className="text-sm">{`直下の directory ${formatNumber(one.under.total)} 個のうち、大きい順に ${formatNumber(one.under.directories.length)} 個を表示しています。`}</p>
          )}
          {one.under.directories.length === 0
            ? <p>下に directory はありません。</p>
            : (
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b">
                      <th className="p-2">directory</th>
                      <th className="p-2 text-right">ファイルの数</th>
                      <th className="p-2 text-right">大きさ (byte)</th>
                      <th className="p-2 text-right">直近 1 日に更新 (byte)</th>
                      <th className="p-2 text-right">直近 7 日に更新 (byte)</th>
                      <th className="p-2 text-right">直近 30 日に更新 (byte)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {one.under.directories.map((directory) => (
                      <tr key={directory.path} className="border-b">
                        <td className="p-2 font-mono text-sm">{directory.path}</td>
                        <td className="p-2 text-right">{formatNumber(directory.files)}</td>
                        <td className="p-2 text-right">{formatNumber(directory.size)}</td>
                        <td className="p-2 text-right">{formatNumber(directory.changed1d)}</td>
                        <td className="p-2 text-right">{formatNumber(directory.changed7d)}</td>
                        <td className="p-2 text-right">{formatNumber(directory.changed30d)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
        </section>
      ))}
    </main>
  )
}
