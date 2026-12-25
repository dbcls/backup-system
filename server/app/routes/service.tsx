import { data, Form, Link, redirect } from "react-router"

import { requireActor } from "~/auth/actor.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { formatInstant, formatNumber, RUN_STATUS_LABEL } from "~/format"
import { cleanAccountName, MAX_ACCOUNT_NAME } from "~/services/names"
import { addOwner, findService, firstConfig, recentRuns, reissueToken, removeOwner, scansOf, tokenOf } from "~/services/services.server"

import type { Route } from "./+types/service"

/** The runs that the page lists. The page of a later step shows the whole history. */
const RUNS_SHOWN = 20

/**
 * One service: what an owner puts on a host, who the owners are, and what the
 * hosts have sent. To somebody who may not see the service, the address
 * responds as an address of no service does.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findService(db, actor, params.id)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })

  const { publicUrl } = loadConfig(process.env)
  // The token goes to the owners only: with it, anybody can send results for the service.
  const token = found.mine ? await tokenOf(db, found.id) : null
  const [scans, runs] = await Promise.all([scansOf(db, found.id), recentRuns(db, found.id, RUNS_SHOWN)])
  return {
    service: {
      id: found.id,
      label: found.label,
      backup: found.backup,
      ended: found.endedAt !== null,
      mine: found.mine,
      owners: found.owners,
    },
    setup: token === null
      ? null
      : {
          config: firstConfig(publicUrl, found, token),
          scanCommand: `zuke scan --server ${publicUrl} --token ${token} <directory>`,
        },
    scans: scans.map((one) => ({ ...one, scannedAt: one.scannedAt.toISOString() })),
    runs: runs.map((one) => ({ ...one, startedAt: one.startedAt.toISOString(), finishedAt: one.finishedAt?.toISOString() ?? null })),
  }
}

const REFUSALS = {
  "account-name": { status: 400, message: `DDBJ account の名前は、1 文字から ${MAX_ACCOUNT_NAME} 文字までで、空白を含めずに入力してください。` },
  "already": { status: 409, message: "その DDBJ account は、すでに担当者です。" },
  "absent": { status: 410, message: "その担当者は、すでに外されています。" },
  "last": { status: 409, message: "ログインしたことのある担当者が他にいないので、外せません。" },
  "unknown": { status: 400, message: "操作を受け付けられませんでした。" },
} as const

function refused(reason: keyof typeof REFUSALS) {
  return data({ ok: false as const, message: REFUSALS[reason].message }, { status: REFUSALS[reason].status })
}

export async function action({ request, params }: Route.ActionArgs) {
  const actor = await requireActor(request)
  const db = getDb()
  const found = await findService(db, actor, params.id)
  if (found === null) throw new Response(null, { status: 404, statusText: "Not Found" })
  // An administrator who is not an owner reads the service and changes nothing.
  if (!found.mine) throw new Response(null, { status: 403, statusText: "Forbidden" })

  const form = await request.formData()
  const typed = (name: string): string => {
    const value = form.get(name)
    return typeof value === "string" ? value : ""
  }
  switch (form.get("intent")) {
    case "reissue-token":
      await reissueToken(db, actor, found)
      return data({ ok: true as const, message: "token を発行し直しました。ホストの実行の設定を置き換えてください。" })
    case "add-owner": {
      const accountName = cleanAccountName(typed("accountName"))
      if (accountName === null) return refused("account-name")
      if (await addOwner(db, actor, found, accountName) === "already") return refused("already")
      return data({ ok: true as const, message: `${accountName} を担当者に足しました。` })
    }
    case "remove-owner": {
      const ownerId = typed("ownerId")
      const outcome = await removeOwner(db, actor, found, ownerId)
      if (outcome === "absent" || outcome === "last") return refused(outcome)
      // Somebody who removed themselves may not see the service any more.
      if (await findService(db, actor, found.id) === null) return redirect("/")
      return data({ ok: true as const, message: "担当者を外しました。" })
    }
    default:
      return refused("unknown")
  }
}

export default function Service({ loaderData, actionData }: Route.ComponentProps) {
  const { service, setup, scans, runs } = loaderData

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 p-6">
      <div>
        <p className="text-sm"><Link className="underline" to="/">サービス</Link></p>
        <h1 className="text-2xl font-bold">{service.label}</h1>
        <p className="text-sm">
          {`id: ${service.id}`}
          {service.ended && "　終了"}
          {!service.backup && "　backup しない"}
        </p>
      </div>

      {actionData !== undefined && (
        <p role={actionData.ok ? "status" : "alert"} className={actionData.ok ? "text-green-800" : "text-red-700"}>{actionData.message}</p>
      )}

      {setup !== null && service.backup && (
        <section className="flex flex-col gap-3">
          <h2 className="text-xl font-bold">ホストに置くもの</h2>
          <p>
            最初の実行の設定です。ホストに
            <code>zuke.json</code>
            として置き、所有者だけが読める権限にします。
          </p>
          <pre className="overflow-x-auto rounded border bg-gray-50 p-3 text-sm" data-testid="first-config">{setup.config}</pre>
          <p><a className="underline" href={`/services/${service.id}/zuke.json`} download="zuke.json">zuke.json をダウンロードする</a></p>
          <p>実行の設定を置かずに、コマンドの引数で scan の結果を送ることもできます。</p>
          <pre className="overflow-x-auto rounded border bg-gray-50 p-3 text-sm">{setup.scanCommand}</pre>
          <Form method="post" onSubmit={(event) => { if (!window.confirm("token を発行し直すと、今の token を書いた実行の設定は使えなくなります。発行し直しますか。")) event.preventDefault() }}>
            <input type="hidden" name="intent" value="reissue-token" />
            <button className="rounded border px-3 py-1">token を発行し直す</button>
          </Form>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-bold">担当者</h2>
        <ul className="flex flex-col gap-1">
          {service.owners.map((owner) => (
            <li key={owner.id} className="flex items-center gap-3">
              <span>{owner.accountName}</span>
              {!owner.signedIn && <span className="text-sm text-gray-600">まだログインしていません</span>}
              {service.mine && (
                <Form method="post">
                  <input type="hidden" name="intent" value="remove-owner" />
                  <input type="hidden" name="ownerId" value={owner.id} />
                  <button className="rounded border px-2 text-sm">外す</button>
                </Form>
              )}
            </li>
          ))}
        </ul>
        {service.mine && (
          <Form method="post" className="flex items-end gap-2">
            <input type="hidden" name="intent" value="add-owner" />
            <label className="flex flex-col gap-1">
              <span>足す人の DDBJ account の名前</span>
              <input className="rounded border p-2" name="accountName" maxLength={MAX_ACCOUNT_NAME} required />
            </label>
            <button className="rounded border px-3 py-2">担当者に足す</button>
          </Form>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-bold">scan の結果</h2>
        {scans.length === 0
          ? <p>scan の結果は、まだ届いていません。</p>
          : (
              <>
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b">
                      <th className="p-2">ホスト</th>
                      <th className="p-2">directory</th>
                      <th className="p-2">scan した日時</th>
                      <th className="p-2 text-right">directory の数</th>
                      <th className="p-2 text-right">ファイルの数</th>
                      <th className="p-2 text-right">大きさ (byte)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scans.map((one) => (
                      <tr key={one.id} className="border-b">
                        <td className="p-2">{one.host}</td>
                        <td className="p-2 font-mono text-sm">{one.root}</td>
                        <td className="p-2">{formatInstant(one.scannedAt)}</td>
                        <td className="p-2 text-right">{formatNumber(one.directories)}</td>
                        <td className="p-2 text-right">{formatNumber(one.files)}</td>
                        <td className="p-2 text-right">{formatNumber(one.size)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p><Link className="underline" to={`/services/${service.id}/plan`}>directory ごとの大きさを見る</Link></p>
              </>
            )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-xl font-bold">実行の履歴</h2>
        {runs.length === 0
          ? <p>実行の結果は、まだ届いていません。</p>
          : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b">
                    <th className="p-2">始めた日時</th>
                    <th className="p-2">ホスト</th>
                    <th className="p-2">ポリシー</th>
                    <th className="p-2">保存先</th>
                    <th className="p-2">結果</th>
                    <th className="p-2 text-right">写した量 (byte)</th>
                    <th className="p-2 text-right">合計の大きさ (byte)</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((one) => (
                    <tr key={one.id} className="border-b align-top">
                      <td className="p-2">{formatInstant(one.startedAt)}</td>
                      <td className="p-2">{one.host}</td>
                      <td className="p-2">{one.policy}</td>
                      <td className="p-2">{one.destination ?? ""}</td>
                      <td className="p-2">
                        {RUN_STATUS_LABEL[one.status]}
                        {one.reason !== null && <span className="block text-sm text-gray-600">{one.reason}</span>}
                      </td>
                      <td className="p-2 text-right">{one.sentBytes === null ? "" : formatNumber(one.sentBytes)}</td>
                      <td className="p-2 text-right">{one.currentBytes === null ? "" : formatNumber(one.currentBytes + (one.historyBytes ?? 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
      </section>
    </main>
  )
}
