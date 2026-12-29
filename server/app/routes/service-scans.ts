/**
 * `POST /services/<id>/scans`: an owner sends the file that `zuke scan
 * --output` wrote, from the screen, for a host that cannot reach the Zuke
 * server. The body is the file itself, and it is stored as a result that
 * `zuke scan` sent is.
 */

import { Refused } from "~/api/errors"
import { scanLimits, storeScanBody } from "~/api/scans.server"
import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { failureOf } from "~/failure.server"
import { ownedService } from "~/services/access.server"

import type { Route } from "./+types/service-scans"

/**
 * What the screen says for each refusal. The messages of the API are in
 * English, for the person at the host, and the screens are in Japanese: of
 * the message, only the number of the line that is wrong is passed on.
 */
function reasonOf(refused: Refused): string {
  if (refused.status === 413) return "directory の数か、ファイルの大きさが、Zuke server が受け取る上限を超えています。zuke scan に --depth を付けて、実行し直してください。"
  if (refused.status === 503) return "Zuke server が、他の scan の結果を保存しています。少し待ってから、送り直してください。"
  const line = /^line (\d+) /.exec(refused.message)?.[1]
  return `scan の結果のファイルとして読めませんでした${line === undefined ? "" : ` (${line} 行目)`}。zuke scan --output が書いたファイルを、そのまま選んでください。`
}

function answer(status: number, message: string): Response {
  return Response.json({ ok: status === 200, message }, { status })
}

export function loader(): Response {
  throw new Response(null, { status: 405, statusText: "Method Not Allowed", headers: { Allow: "POST" } })
}

export async function action({ request, params }: Route.ActionArgs): Promise<Response> {
  const { service } = await ownedService(request, params.id)
  if (request.method !== "POST") throw new Response(null, { status: 405, statusText: "Method Not Allowed", headers: { Allow: "POST" } })

  const limits = scanLimits(loadConfig(process.env).scanMaxDirectories)
  // A body that says it is too large is refused before any of it is read.
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > limits.bodyBytes) return answer(413, reasonOf(new Refused(413, "")))
  if (request.body === null) return answer(400, "ファイルが空です。")

  try {
    const stored = await storeScanBody(getDb(), service.id, request.body, limits)
    return answer(200, stored === "stored" ? "scan の結果を保存しました。" : "同じか、より新しい scan の結果が、すでに保存されています。")
  } catch (error) {
    if (error instanceof Refused) return answer(error.status, reasonOf(error))
    console.error("POST /services/:id/scans", failureOf(error))
    return answer(500, "scan の結果を保存できませんでした。")
  }
}
