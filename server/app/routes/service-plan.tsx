import { getDb } from "~/db/client.server"
import { formatNumber, formatSize } from "~/format"
import { ownedService } from "~/services/access.server"
import { directoriesUnder, scansOf } from "~/services/services.server"
import { Callout, Card, EmptyNotice, Instant, Lead, Mono, SectionHeading, Table, Td, TextLink, Th, Tr } from "~/ui"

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
  const { service } = await ownedService(request, params.id)
  const db = getDb()
  const scans = await scansOf(db, service.id)
  return {
    serviceId: service.id,
    scans: await Promise.all(scans.map(async (one) => ({
      ...one,
      scannedAt: one.scannedAt.toISOString(),
      under: await directoriesUnder(db, one.id, ROOT, DIRECTORIES_SHOWN),
    }))),
  }
}

export default function ServicePlan({ loaderData }: Route.ComponentProps) {
  const { serviceId, scans } = loaderData

  return (
    <>
      {scans.length === 0 && (
        <Card>
          <SectionHeading>scan の結果</SectionHeading>
          <EmptyNotice>scan の結果は、まだ届いていません。</EmptyNotice>
          <Lead>
            <TextLink to={`/services/${serviceId}/setup`}>ホストへの導入</TextLink>
            {" の手順 3 で、ホストの directory を scan します。"}
          </Lead>
        </Card>
      )}

      {scans.map((one) => (
        <Card key={one.id}>
          <SectionHeading>
            <Mono>{`${one.host}:${one.root}`}</Mono>
          </SectionHeading>
          <div className="mt-2 flex flex-col gap-3">
            <Lead>
              <Instant iso={one.scannedAt} />
              {` に scan。ファイル ${formatNumber(one.files)} 個、${formatSize(one.size)}。`}
            </Lead>
            {one.unreadable > 0 && (
              <Callout tone="warn">{`読めなかった directory とファイルが ${formatNumber(one.unreadable)} 個あり、大きさは実際より小さいことがあります。`}</Callout>
            )}
            {one.under.total > one.under.directories.length && (
              <Lead>{`直下の directory ${formatNumber(one.under.total)} 個のうち、大きい順に ${formatNumber(one.under.directories.length)} 個を表示しています。`}</Lead>
            )}
          </div>
          <div className="mt-3">
            {one.under.directories.length === 0
              ? <EmptyNotice>直下に directory はありません。</EmptyNotice>
              : (
                  <Table caption={`${one.host} の ${one.root} の直下の directory`}>
                    <thead>
                      <tr>
                        <Th>directory</Th>
                        <Th align="right">ファイルの数</Th>
                        <Th align="right">大きさ</Th>
                        <Th align="right">直近 1 日に更新</Th>
                        <Th align="right">直近 7 日に更新</Th>
                        <Th align="right">直近 30 日に更新</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {one.under.directories.map((directory) => (
                        <Tr key={directory.path}>
                          <Td><span className="break-all"><Mono>{directory.path}</Mono></span></Td>
                          <Td align="right">{formatNumber(directory.files)}</Td>
                          <Td align="right">{formatSize(directory.size)}</Td>
                          <Td align="right">{formatSize(directory.changed1d)}</Td>
                          <Td align="right">{formatSize(directory.changed7d)}</Td>
                          <Td align="right">{formatSize(directory.changed30d)}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                )}
          </div>
        </Card>
      ))}
    </>
  )
}
