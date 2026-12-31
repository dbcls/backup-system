import type { ReactNode } from "react"

import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { DestinationName } from "~/destinations/views"
import { formatNumber, formatSize } from "~/format"
import type { CopyState } from "~/plan/copies"
import { compareCopies } from "~/plan/copies.server"
import { ScanUpload } from "~/plan/screen/upload"
import { type DestinationNeed, type HostSetup, hostSetups } from "~/plan/setup.server"
import { seenService } from "~/services/access.server"
import { configCopyText } from "~/services/config-copy"
import { firstConfig, scansOf, tokenOf } from "~/services/services.server"
import { ButtonLink, Callout, Card, CodeBlock, DiffBlock, type DiffRow, DownloadButton, EmptyNotice, Instant, Lead, Mono, PartLink, SectionHeading, StatusTag, Swatch, Table, Td, Th, Tr } from "~/ui"

import type { Route } from "./+types/service-setup"

/** The ids of the parts that other places link to. */
const COPIES = "copies"
const SCAN = "scan"

/**
 * What an owner puts on a host, in the order of the steps, and what the hosts
 * sent back: the copies of their configuration files, each compared with the
 * file that the plan makes for the host now.
 *
 * **The token goes to the owners only**: with it, anybody can send results
 * for the service. An administrator who is not an owner gets the copies and
 * what the comparison says, which have no token.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const { publicUrl } = loadConfig(process.env)
  const [token, scans, compared] = await Promise.all([
    service.mine ? tokenOf(db, service.id) : null,
    service.mine ? scansOf(db, service.id) : [],
    compareCopies(db, service, publicUrl, { lines: true }),
  ])
  const hosts = token === null ? [] : await hostSetups(db, service, { url: publicUrl, token })
  const stateOf = new Map(compared.hosts.map((one) => [one.host, one.state]))
  const savedAt = compared.saved?.at ?? null
  return {
    serviceId: service.id,
    setup: token === null
      ? null
      : {
          config: firstConfig(publicUrl, service, token),
          scanByArguments: `zuke scan --server ${publicUrl} --token ${token} <directory>`,
          scans: scans.map((one) => ({ id: one.id, host: one.host, root: one.root, scannedAt: one.scannedAt.toISOString(), files: one.files, size: one.size })),
          hosts: hosts.map((one) => ({ ...one, differs: stateOf.get(one.host) === "different" })),
        },
    saved: compared.saved === null ? null : { at: compared.saved.at.toISOString(), byName: compared.saved.byName },
    // A host that runs something else than the plan says is what the reader has to look at.
    copies: [...compared.hosts].sort((a, b) => Number(b.state === "different") - Number(a.state === "different")).map((one) => {
      return {
        host: one.host,
        state: one.state,
        startedAt: one.copy?.startedAt.toISOString() ?? null,
        /** Whether a run of the host arrived after the plan was saved last: the host then runs another file than the plan makes, and not only an older one. */
        afterSave: one.copy !== null && savedAt !== null && one.copy.receivedAt > savedAt,
        /** Null for a host that sent none, and for a copy too large to read. */
        text: one.copy === null || one.copy.large ? null : configCopyText(one.copy.config),
        lines: one.lines,
      }
    }),
  }
}

function Step({ number, title, id, children }: { number: number, title: string, id?: string, children: ReactNode }) {
  return (
    <li id={id} className="grid scroll-mt-4 grid-cols-[2rem_1fr] gap-3 border-b border-brand-soft py-4 first:pt-0 last:border-b-0 last:pb-0">
      <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-pill border border-brand-tint bg-brand-soft font-mono text-fs-label font-semibold text-brand-deep">{number}</span>
      <div className="flex min-w-0 flex-col gap-2.5">
        <h3 className="pt-0.5 text-fs-body font-bold text-ink">
          <span className="sr-only">{`手順 ${number}: `}</span>
          {title}
        </h3>
        {children}
      </div>
    </li>
  )
}

/** Another way to do a step, for the few who need it. */
function More({ title, children }: { title: string, children: ReactNode }) {
  return (
    <details>
      <summary className="w-fit cursor-pointer text-fs-body-sm font-semibold text-brand hover:text-brand-deep">{title}</summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}

function Text({ children }: { children: ReactNode }) {
  return <p className="max-w-content-narrow text-fs-body-sm leading-relaxed text-ink-mid">{children}</p>
}

/** The part of a step that is for one host. The file and the lines of each host are different. */
function ForHost({ host, children }: { host: string, children: ReactNode }) {
  return (
    <div role="group" aria-label={`ホスト ${host}`} className="flex min-w-0 flex-col gap-2.5">
      <p className="text-fs-body-sm font-semibold text-ink">
        {"ホスト "}
        {host}
      </p>
      {children}
    </div>
  )
}

/** What a destination needs on the host before a policy copies to it. */
function Need({ need }: { need: DestinationNeed }) {
  if (need.type === "s3") {
    return (
      <>
        {need.credentialsFiles.map((file) => (
          <span key={file ?? ""} className="block">
            {"鍵ファイル "}
            <span className="break-all"><Mono>{file ?? `${need.name}.credentials`}</Mono></span>
            {file === null ? " を、zuke.json と同じ directory に置く (所有者だけが読める権限)" : " を置く (所有者だけが読める権限)"}
          </span>
        ))}
      </>
    )
  }
  if (need.type === "remote") {
    return (
      <>
        <Mono>{`ssh ${need.host}`}</Mono>
        {" で、入力なしに接続できるようにする ("}
        <Mono>~/.ssh/config</Mono>
        {" の "}
        <Mono>{`Host ${need.host}`}</Mono>
        )
        <span className="block break-all text-ink-soft">
          {"コピー先: "}
          <Mono>{`${need.host}:${need.path}`}</Mono>
        </span>
      </>
    )
  }
  return (
    <>
      <span className="break-all"><Mono>{need.path}</Mono></span>
      {" に、サービスのアカウントが書けるようにする"}
    </>
  )
}

function HostFile({ under, one }: { under: string, one: HostSetup & { differs: boolean } }) {
  return (
    <ForHost host={one.host}>
      {one.differs && (
        <Callout tone="warn">
          ホストは、この設定と違う設定で動いています。
          <PartLink to={`#${COPIES}`}>違いを見る</PartLink>
        </Callout>
      )}
      <CodeBlock label={`${one.host} の zuke.json`}>{one.config}</CodeBlock>
      <div><DownloadButton href={`${under}/zuke.json?host=${encodeURIComponent(one.host)}`} download="zuke.json">zuke.json をダウンロード</DownloadButton></div>
      <Table caption={`${one.host} に必要な準備`}>
        <thead>
          <tr>
            <Th>保存先</Th>
            <Th>ホストに必要な準備</Th>
          </tr>
        </thead>
        <tbody>
          {one.needs.map((need) => (
            <Tr key={need.name}>
              <Td nowrap><DestinationName name={need.name} label={need.label} /></Td>
              <Td><Need need={need} /></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </ForHost>
  )
}

const COPY_STATE: Record<Exclude<CopyState, "uncompared">, { label: string, tone: "success" | "warning" | "idle", mark: "check" | "alert" | "dash" }> = {
  same: { label: "保存した設定と同じ", tone: "success", mark: "check" },
  different: { label: "保存した設定と違う", tone: "warning", mark: "alert" },
  unplanned: { label: "保存した設定に無い", tone: "warning", mark: "alert" },
  absent: { label: "未受信", tone: "idle", mark: "dash" },
  large: { label: "大きすぎるため比較なし", tone: "idle", mark: "dash" },
}

interface CopyView {
  host: string
  state: CopyState
  startedAt: string | null
  afterSave: boolean
  text: string | null
  lines: DiffRow[] | null
}

/** The copy of one host: what the comparison with the plan says, the lines that differ, and the copy itself. */
function HostCopy({ one }: { one: CopyView }) {
  const look = one.state === "uncompared" ? null : COPY_STATE[one.state]
  return (
    <div role="group" aria-label={`ホスト ${one.host} の現在の設定`} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fs-body-sm">
        <span className="font-bold text-ink">{one.host}</span>
        {look !== null && <StatusTag tone={look.tone} mark={look.mark}>{look.label}</StatusTag>}
        {one.startedAt !== null && (
          <span className="text-ink-soft">
            <Instant iso={one.startedAt} />
            {" の実行時"}
          </span>
        )}
      </div>

      {one.state === "absent" && (
        <p className="text-fs-body-sm text-ink-mid">最初の実行が始まると、ここに表示されます。</p>
      )}
      {one.state === "unplanned" && (
        <p className="text-fs-body-sm leading-relaxed text-ink-mid">
          このホストのポリシーは、保存した設定にありません。使わなくなったホストなら、crontab から zuke の行を削除してください。
        </p>
      )}
      {one.state === "different" && (
        <>
          <p className="text-fs-body-sm leading-relaxed text-ink-mid">
            {one.afterSave
              ? "ポリシーを保存した後も、違う設定で実行されています。"
              : "保存した設定が、まだホストに反映されていません。"}
            手順 5 の zuke.json に置き換え、手順 7 の crontab も確認してください。
          </p>
          {one.lines !== null && (
            <>
              <DiffBlock label={`${one.host} の現在の設定と、保存した設定の違い`} lines={one.lines} />
              <p className="flex gap-5 text-fs-label text-ink-soft">
                <span>- ホストの現在の設定</span>
                <span>+ 保存した設定</span>
              </p>
            </>
          )}
        </>
      )}

      {one.startedAt !== null && (one.text === null
        ? <EmptyNotice>大きすぎるため表示できません。</EmptyNotice>
        : (
            <details>
              <summary className="w-fit cursor-pointer text-fs-label font-semibold text-brand hover:text-brand-deep">zuke.json を表示</summary>
              <div className="mt-2"><CodeBlock label={`${one.host} の現在の設定`}>{one.text}</CodeBlock></div>
            </details>
          ))}
    </div>
  )
}

export default function ServiceSetup({ loaderData }: Route.ComponentProps) {
  const { serviceId, setup, saved, copies } = loaderData
  const under = `/services/${serviceId}`
  // What the mark on the tab is about is the first thing on the screen.
  const differs = copies.some((one) => one.state === "different")
  const current = (
    <div id={COPIES} className="scroll-mt-4">
      <Card>
        <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
          <SectionHeading>ホストの現在の設定</SectionHeading>
          {saved !== null && (
            <span className="text-fs-body-sm text-ink-soft">
              {"ポリシーの最後の保存: "}
              <Instant iso={saved.at} />
              {` (${saved.byName})`}
            </span>
          )}
        </div>
        {saved !== null && copies.length > 0 && <p className="mt-2 text-fs-label text-ink-soft">token、環境変数の値、サービス名は比較しません。</p>}
        {copies.length === 0
          ? <EmptyNotice>まだ届いていません。</EmptyNotice>
          : (
              <div className="mt-4 flex flex-col gap-6">
                {copies.map((one) => <HostCopy key={one.host} one={one} />)}
              </div>
            )}
      </Card>
    </div>
  )

  return (
    <>
      {differs && current}
      {setup !== null && (
        <Card>
          <SectionHeading>導入の手順</SectionHeading>
          <div className="mt-2">
            <Lead>ホストで、サービスのアカウントを使って行います。root は不要です。</Lead>
          </div>
          <ol className="mt-5">
            <Step number={1} title="zuke を置く">
              <Text>
                <Mono>zuke</Mono>
                {" の binary を、サービスのアカウントが実行できる場所に置きます。"}
              </Text>
            </Step>
            <Step number={2} title="最初の設定を置く">
              <Text>
                <Mono>zuke.json</Mono>
                {" として保存します。token を含むため、所有者だけが読める権限にしてください。"}
              </Text>
              <CodeBlock label="最初の zuke.json" testId="first-config">{setup.config}</CodeBlock>
              <div><DownloadButton href={`${under}/zuke.json`} download="zuke.json">zuke.json をダウンロード</DownloadButton></div>
            </Step>
            <Step number={3} title="scan を実行する" id={SCAN}>
              <Text>directory ごとのサイズを調べて、Zuke に送ります。</Text>
              <CodeBlock label="scan のコマンド">{"zuke scan --config <zuke.json の path> <directory>"}</CodeBlock>
              <More title="zuke.json を使わずに実行する">
                <CodeBlock label="引数で送る scan のコマンド">{setup.scanByArguments}</CodeBlock>
              </More>
              <More title="ホストが Zuke に接続できないとき">
                <ScanUpload serviceId={serviceId} />
              </More>
              {setup.scans.length > 0 && (
                <Table caption="scan 結果">
                  <thead>
                    <tr>
                      <Th>ホスト</Th>
                      <Th>directory</Th>
                      <Th>日時</Th>
                      <Th align="right">ファイル数</Th>
                      <Th align="right">サイズ</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {setup.scans.map((one) => (
                      <Tr key={one.id}>
                        <Td nowrap>{one.host}</Td>
                        <Td><span className="break-all"><Mono>{one.root}</Mono></span></Td>
                        <Td nowrap><Instant iso={one.scannedAt} /></Td>
                        <Td align="right">{formatNumber(one.files)}</Td>
                        <Td align="right">{formatSize(one.size)}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Step>
            <Step number={4} title="ポリシーを決める">
              <Text>directory ごとに、頻度、保持数、保存先を選びます。</Text>
              <div><ButtonLink to={`${under}/plan`} icon="sliders">ポリシーを決める</ButtonLink></div>
            </Step>
            <Step number={5} title="設定を置き換える">
              {setup.hosts.length === 0
                ? <Text>ポリシーを保存すると、ホストに置く設定がここに表示されます。</Text>
                : (
                    <>
                      <Text>
                        {"ホストの "}
                        <Mono>zuke.json</Mono>
                        {" を、次の内容に置き換えます。権限は、手順 2 と同じです。"}
                      </Text>
                      {setup.hosts.map((one) => <HostFile key={one.host} under={under} one={one} />)}
                    </>
                  )}
            </Step>
            <Step number={6} title="初回を実行する">
              <Text>--dry-run でコピーする量を確認してから、実行します。データが多いと、数日かかります。事前コマンドは、--dry-run では実行されません。</Text>
              {setup.hosts.length === 0
                ? <CodeBlock label="初回を実行するコマンド">{"zuke run --config <zuke.json の path> --policy <ポリシー名> --dry-run\nzuke run --config <zuke.json の path> --policy <ポリシー名>"}</CodeBlock>
                : setup.hosts.map((one) => (
                    <ForHost key={one.host} host={one.host}>
                      <CodeBlock label={`${one.host} で初回を実行するコマンド`}>{one.commands}</CodeBlock>
                    </ForHost>
                  ))}
            </Step>
            <Step number={7} title="crontab に追加する">
              <Text>
                {"初回が成功したら、サービスのアカウントの crontab に追加します。"}
                {setup.hosts.length > 0 && (
                  <>
                    <Mono>{"<zuke の path>"}</Mono>
                    {" と "}
                    <Mono>{"<zuke.json の path>"}</Mono>
                    {" は、ホストでの path に書き換えてください。"}
                  </>
                )}
              </Text>
              {setup.hosts.map((one) => (
                <ForHost key={one.host} host={one.host}>
                  <CodeBlock label={`${one.host} の crontab の行`}>{one.crontab}</CodeBlock>
                  <ul className="flex flex-wrap gap-x-5 gap-y-1 text-fs-body-sm text-ink-mid">
                    {one.policies.map((policy) => (
                      <li key={policy.name} className="inline-flex items-center gap-1.5">
                        <Swatch series={policy.slot} />
                        <span>{`${policy.name} ${policy.starts}`}</span>
                      </li>
                    ))}
                  </ul>
                </ForHost>
              ))}
            </Step>
          </ol>
        </Card>
      )}

      {!differs && current}
    </>
  )
}
