import type { ReactNode } from "react"

import { loadConfig } from "~/config.server"
import { getDb } from "~/db/client.server"
import { DestinationName } from "~/destinations/views"
import { formatNumber, formatSize } from "~/format"
import { ScanUpload } from "~/plan/screen/upload"
import { type DestinationNeed, type HostSetup, hostSetups } from "~/plan/setup.server"
import { seenService } from "~/services/access.server"
import { configCopyText } from "~/services/config-copy"
import { firstConfig, scansOf, tokenOf } from "~/services/services.server"
import { configCopiesOf } from "~/services/state.server"
import { Card, CodeBlock, DownloadButton, EmptyNotice, Instant, Lead, Mono, SectionHeading, Swatch, Table, Td, TextLink, Th, Tr } from "~/ui"

import type { Route } from "./+types/service-setup"

/** A copy longer than this is not drawn: a host can send a configuration file of any size. */
const COPY_SHOWN = 64 * 1024

/**
 * What an owner puts on a host, in the order of the steps, and what the hosts
 * sent back: the copies of their configuration files.
 *
 * **The token goes to the owners only**: with it, anybody can send results
 * for the service. An administrator who is not an owner gets the copies,
 * which have no token.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await seenService(request, params.id)
  const db = getDb()
  const { publicUrl } = loadConfig(process.env)
  const [token, scans, copies] = await Promise.all([
    service.mine ? tokenOf(db, service.id) : null,
    service.mine ? scansOf(db, service.id) : [],
    configCopiesOf(db, service.id),
  ])
  const hosts = token === null ? [] : await hostSetups(db, service, { url: publicUrl, token })
  return {
    serviceId: service.id,
    setup: token === null
      ? null
      : {
          config: firstConfig(publicUrl, service, token),
          scanByArguments: `zuke scan --server ${publicUrl} --token ${token} <directory>`,
          scans: scans.map((one) => ({ id: one.id, host: one.host, root: one.root, scannedAt: one.scannedAt.toISOString(), files: one.files, size: one.size })),
          hosts,
        },
    copies: copies.map((one) => {
      const text = configCopyText(one.config)
      return { host: one.host, startedAt: one.startedAt.toISOString(), text: text.length > COPY_SHOWN ? null : text }
    }),
  }
}

function Step({ number, title, children }: { number: number, title: string, children: ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_1fr] gap-3 border-b border-brand-soft py-4 first:pt-0 last:border-b-0 last:pb-0">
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

function Text({ children }: { children: ReactNode }) {
  return <p className="max-w-content-narrow text-fs-body-sm leading-relaxed text-ink-mid">{children}</p>
}

/** The part of a step that is for one host. The file and the lines of each host are different. */
function ForHost({ host, children }: { host: string, children: ReactNode }) {
  return (
    <div role="group" aria-label={`ホスト ${host}`} className="flex min-w-0 flex-col gap-2.5">
      <p className="text-fs-body-sm font-semibold text-ink">
        {"ホスト "}
        <Mono>{host}</Mono>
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
            {"鍵のファイル "}
            <span className="break-all"><Mono>{file ?? `${need.name}.credentials`}</Mono></span>
            {file === null ? " を、実行の設定と同じ directory に、所有者だけが読める権限で置きます。" : " を、所有者だけが読める権限で置きます。"}
          </span>
        ))}
        <span className="block text-ink-soft">鍵は、管理者から受け取ります。頼み方は、保存先の使い方の説明にあります。</span>
      </>
    )
  }
  if (need.type === "remote") {
    return (
      <>
        {"ssh の設定のファイルに "}
        <Mono>{`Host ${need.host}`}</Mono>
        {" を書き、サービスのアカウントが、"}
        <Mono>{`ssh ${need.host}`}</Mono>
        {" で、入力なしに接続できるようにします。写す先は "}
        <span className="break-all"><Mono>{`${need.host}:${need.path}`}</Mono></span>
        {" です。"}
      </>
    )
  }
  return (
    <>
      {"サービスのアカウントが、ホストに mount された "}
      <span className="break-all"><Mono>{need.path}</Mono></span>
      {" に書けるようにします。"}
    </>
  )
}

function HostFile({ under, one }: { under: string, one: HostSetup }) {
  return (
    <ForHost host={one.host}>
      <CodeBlock label={`${one.host} の実行の設定`}>{one.config}</CodeBlock>
      <div><DownloadButton href={`${under}/zuke.json?host=${encodeURIComponent(one.host)}`} download="zuke.json">zuke.json をダウンロードする</DownloadButton></div>
      <Table caption={`${one.host} に、保存先ごとに用意するもの`}>
        <thead>
          <tr>
            <Th>保存先</Th>
            <Th>ホストに用意するもの</Th>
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

export default function ServiceSetup({ loaderData }: Route.ComponentProps) {
  const { serviceId, setup, copies } = loaderData
  const under = `/services/${serviceId}`

  return (
    <>
      {setup !== null && (
        <Card>
          <SectionHeading>導入の手順</SectionHeading>
          <div className="mt-2">
            <Lead>サービスが動くホストで、サービスのアカウントで行います。root は要りません。</Lead>
          </div>
          <ol className="mt-5">
            <Step number={1} title="zuke を置く">
              <Text>
                <Mono>zuke</Mono>
                {" の binary を、ホストの、サービスのアカウントが実行できる場所に置きます。"}
              </Text>
            </Step>
            <Step number={2} title="実行の設定を置く">
              <Text>
                {"下の内容を、ホストに "}
                <Mono>zuke.json</Mono>
                {" として置き、所有者だけが読める権限にします。token が入っています。"}
              </Text>
              <CodeBlock label="実行の設定" testId="first-config">{setup.config}</CodeBlock>
              <div><DownloadButton href={`${under}/zuke.json`} download="zuke.json">zuke.json をダウンロードする</DownloadButton></div>
            </Step>
            <Step number={3} title="scan する">
              <Text>写す候補の directory を scan して、directory ごとの大きさを Zuke server に送ります。</Text>
              <CodeBlock label="scan のコマンド">{"zuke scan --config <zuke.json の path> <directory>"}</CodeBlock>
              <Text>実行の設定を置かずに、引数で送ることもできます。</Text>
              <CodeBlock label="引数で送る scan のコマンド">{setup.scanByArguments}</CodeBlock>
              <ScanUpload serviceId={serviceId} />
              {setup.scans.length === 0
                ? <EmptyNotice>scan の結果は、まだ届いていません。</EmptyNotice>
                : (
                    <Table caption="届いた scan の結果">
                      <thead>
                        <tr>
                          <Th>ホスト</Th>
                          <Th>directory</Th>
                          <Th>scan した時刻</Th>
                          <Th align="right">ファイルの数</Th>
                          <Th align="right">大きさ</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {setup.scans.map((one) => (
                          <Tr key={one.id}>
                            <Td nowrap><Mono>{one.host}</Mono></Td>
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
            <Step number={4} title="ポリシーを調整する">
              <Text>
                <TextLink to={`${under}/plan`}>ポリシーの調整</TextLink>
                {" で、scan した directory ごとに、写す間隔、残す数、保存先を選びます。"}
              </Text>
            </Step>
            <Step number={5} title="実行の設定を置き換えて、保存先ごとに用意する">
              <Text>
                {"ポリシーの調整で保存した内容から作った実行の設定で、ホストの "}
                <Mono>zuke.json</Mono>
                {" を置き換えます。token が入っているので、所有者だけが読める権限にします。保存先の鍵は、実行の設定には入っていません。"}
              </Text>
              {setup.hosts.length === 0
                ? <EmptyNotice>ポリシーの調整で、directory にポリシーを選んで保存すると、ここに、ホストごとの実行の設定を表示します。</EmptyNotice>
                : setup.hosts.map((one) => <HostFile key={one.host} under={under} one={one} />)}
            </Step>
            <Step number={6} title="確かめて、初回の実行を起動する">
              <Text>ポリシーごとに、写すファイルの量を確かめてから、初回の実行を手で起動します。大きいデータでは、数日かかります。--dry-run を付けた実行は、コピーの前のコマンドを実行しません。</Text>
              {setup.hosts.length === 0
                ? <CodeBlock label="確かめるコマンドと、初回の実行のコマンド">{"zuke run --config <zuke.json の path> --policy <ポリシーの名前> --dry-run\nzuke run --config <zuke.json の path> --policy <ポリシーの名前>"}</CodeBlock>
                : setup.hosts.map((one) => (
                    <ForHost key={one.host} host={one.host}>
                      <CodeBlock label={`${one.host} で確かめるコマンドと、初回の実行のコマンド`}>{one.commands}</CodeBlock>
                    </ForHost>
                  ))}
            </Step>
            <Step number={7} title="crontab に行を足す">
              <Text>
                {"初回の実行が成功したら、サービスのアカウントの crontab に、ポリシーごとの行を足します。行の "}
                <Mono>{"<zuke の path>"}</Mono>
                {" と "}
                <Mono>{"<zuke.json の path>"}</Mono>
                {" は、ホストの path に書き換えます。時刻は、ポリシーの調整で入力した起動する時刻で、ホストの時計の時刻です。"}
              </Text>
              {setup.hosts.map((one) => (
                <ForHost key={one.host} host={one.host}>
                  <CodeBlock label={`${one.host} の crontab の行`}>{one.crontab}</CodeBlock>
                  <ul className="flex flex-wrap gap-x-5 gap-y-1 text-fs-body-sm text-ink-mid">
                    {one.policies.map((policy) => (
                      <li key={policy.name} className="inline-flex items-center gap-1.5">
                        <Swatch series={policy.slot} />
                        <Mono>{policy.name}</Mono>
                        {policy.starts}
                      </li>
                    ))}
                  </ul>
                </ForHost>
              ))}
            </Step>
          </ol>
        </Card>
      )}

      <Card>
        <SectionHeading>ホストから届いた実行の設定の写し</SectionHeading>
        <div className="mt-2">
          <Lead>
            <Mono>zuke run</Mono>
            {" が、開始と結果と一緒に送る、ホストの実行の設定のファイルの中身です。token は入っていません。"}
          </Lead>
        </div>
        {copies.length === 0
          ? <EmptyNotice>実行の設定の写しは、まだ届いていません。</EmptyNotice>
          : (
              <div className="mt-4 flex flex-col gap-5">
                {copies.map((one) => (
                  <div key={one.host} className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-fs-body-sm">
                      <span className="font-bold text-ink"><Mono>{one.host}</Mono></span>
                      <span className="text-ink-soft">
                        <Instant iso={one.startedAt} />
                        {" に始めた実行が送った写し"}
                      </span>
                    </div>
                    {one.text === null
                      ? <EmptyNotice>写しが大きいので、表示しません。</EmptyNotice>
                      : <CodeBlock label={`${one.host} の実行の設定の写し`}>{one.text}</CodeBlock>}
                  </div>
                ))}
              </div>
            )}
      </Card>
    </>
  )
}
