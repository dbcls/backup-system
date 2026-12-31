import { useState } from "react"
import { useRevalidator } from "react-router"

import { Button, Callout, CodeBlock, TextLink } from "~/ui"

type Sent =
  | { state: "idle" }
  | { state: "sending" }
  | { state: "answered", ok: boolean, message: string }

/**
 * Sends the file that `zuke scan --output` wrote, for a host that cannot
 * reach the Zuke server. The file goes as it is, as the body of one request,
 * and the Zuke server stores it as it stores a result that `zuke scan` sent:
 * a file of a large service has many megabytes, and nothing reads it into
 * memory on the way.
 */
export function ScanUpload({ serviceId }: { serviceId: string }) {
  const [file, setFile] = useState<File | null>(null)
  const [sent, setSent] = useState<Sent>({ state: "idle" })
  const revalidator = useRevalidator()

  const send = async () => {
    if (file === null) return
    setSent({ state: "sending" })
    try {
      const response = await fetch(`/services/${serviceId}/scans`, { method: "POST", body: file, headers: { "Content-Type": "application/gzip" } })
      const answer = await response.json() as { ok: boolean, message: string }
      setSent({ state: "answered", ok: answer.ok, message: answer.message })
      // The table of the results on the screen is read again.
      if (answer.ok) await revalidator.revalidate()
    } catch {
      setSent({ state: "answered", ok: false, message: "ファイルを送れませんでした。もう一度、送ってください。" })
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-button border border-border-soft bg-surface-subtle p-4">
      <p className="text-fs-body-sm font-bold text-ink">ホストが Zuke server に接続できないとき</p>
      <p className="max-w-content-narrow text-fs-body-sm leading-relaxed text-ink-mid">結果をファイルに出力して、ここで送ります。</p>
      <CodeBlock label="ファイルに出力する scan のコマンド">{"zuke scan --output scan.jsonl.gz <directory>"}</CodeBlock>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="file"
          aria-label="scan の結果のファイル"
          accept=".gz,application/gzip"
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setSent({ state: "idle" })
          }}
          className="max-w-full text-fs-body-sm text-ink-mid file:mr-3 file:h-7 file:cursor-pointer file:rounded-button file:border file:border-solid file:border-brand-light file:bg-surface file:px-3 file:text-fs-body-sm file:font-semibold file:text-brand hover:file:border-brand hover:file:bg-brand-soft"
        />
        <Button type="button" kind="primary" icon="send" disabled={file === null || sent.state === "sending"} onClick={() => { void send() }}>
          {sent.state === "sending" ? "送信中…" : "送信"}
        </Button>
      </div>
      {sent.state === "answered" && (
        <Callout tone={sent.ok ? "ok" : "critical"} role={sent.ok ? "status" : "alert"}>
          {sent.message}
          {sent.ok && (
            <>
              {" "}
              <TextLink to={`/services/${serviceId}/plan`}>ポリシーの調整</TextLink>
              {" で、directory を選びます。"}
            </>
          )}
        </Callout>
      )}
    </div>
  )
}
