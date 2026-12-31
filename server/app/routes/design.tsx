import type { ReactNode } from "react"

import { formatSize } from "~/format"
import { RUN_STATUS, RunStatusTag, SERVICE_STATUS, ServiceStatusTag } from "~/services/status-view"
import {
  ArrowLink,
  Button,
  ButtonLink,
  Callout,
  Card,
  CellInput,
  CellSelect,
  Check,
  Choice,
  ChoiceGroup,
  Chooser,
  cn,
  CodeBlock,
  Conditions,
  ConfirmButton,
  Dash,
  DiffBlock,
  DownloadButton,
  EmptyNotice,
  ExternalLink,
  Fact,
  Facts,
  IconButton,
  Instant,
  Lead,
  LineChart,
  Meter,
  Mono,
  NoteRow,
  Page,
  PageHeading,
  Pager,
  PartsMeter,
  RefineChoice,
  RefinedList,
  RefineGroup,
  SectionHeading,
  SelectField,
  sizeScale,
  Soft,
  Swatch,
  Table,
  Tabs,
  Tag,
  Td,
  TextArea,
  TextField,
  TextLink,
  Th,
  Tr,
} from "~/ui"

/**
 * The catalog of the look of the Zuke server: the tokens, and every part in
 * every state. The values on this screen are samples. The route exists in
 * development only (`routes.ts`).
 */
export function meta() {
  return [{ title: "見た目の見本 - Zuke" }, { name: "robots", content: "noindex" }]
}

const COLORS: { group: string, tokens: { name: string, swatch: string, use: string }[] }[] = [
  {
    group: "brand",
    tokens: [
      { name: "brand", swatch: "bg-brand", use: "主のボタン、リンク、見出しの左の線" },
      { name: "brand-deep", swatch: "bg-brand-deep", use: "brand の hover、強い文字" },
      { name: "brand-light", swatch: "bg-brand-light", use: "選んだ選択肢の枠" },
      { name: "brand-tint", swatch: "bg-brand-tint", use: "入力欄の focus の外側" },
      { name: "brand-soft", swatch: "bg-brand-soft", use: "白いボタンの hover、表の行の間の線" },
    ],
  },
  {
    group: "ink",
    tokens: [
      { name: "ink", swatch: "bg-ink", use: "見出し、本文" },
      { name: "ink-mid", swatch: "bg-ink-mid", use: "補足の文" },
      { name: "ink-soft", swatch: "bg-ink-soft", use: "列の見出し、時刻、hint" },
      { name: "ink-softer", swatch: "bg-ink-softer", use: "飾りだけ (文字には使わない)" },
    ],
  },
  {
    group: "surface",
    tokens: [
      { name: "surface", swatch: "bg-surface", use: "Card、header、footer" },
      { name: "surface-subtle", swatch: "bg-surface-subtle", use: "ページの地" },
      { name: "border-soft", swatch: "bg-border-soft", use: "枠、区切りの線" },
      { name: "focus", swatch: "bg-focus", use: "focus の外側の輪" },
    ],
  },
  {
    group: "status",
    tokens: [
      { name: "critical-bg / fg / border", swatch: "bg-critical-fg", use: "失敗、断られた操作" },
      { name: "warn-bg / fg / border", swatch: "bg-warn-fg", use: "注意" },
      { name: "ok-bg / fg / border", swatch: "bg-ok-fg", use: "成功、できた操作" },
    ],
  },
]

const TYPE: { name: string, sample: string, className: string }[] = [
  { name: "fs-h1 28px bold", sample: "Services", className: "text-fs-h1 leading-tight font-bold tracking-h1" },
  { name: "fs-h2 18px bold", sample: "実行履歴", className: "text-fs-h2 leading-tight font-bold" },
  { name: "fs-body 14px", sample: "directory ごとに、頻度、保持数、保存先を選びます。", className: "text-fs-body" },
  { name: "fs-body-sm 13px", sample: "表の中の文字、Card の中の説明の文。", className: "text-fs-body-sm" },
  { name: "fs-label 12px", sample: "列の見出し、時刻、hint", className: "text-fs-label text-ink-soft" },
  { name: "fs-micro 11px", sample: "小さい Tag", className: "text-fs-micro" },
  { name: "mono (IBM Plex Mono)", sample: "/data/humandbs/backup  a014.ddbj.nig.ac.jp  2026/12/24 04:31", className: "font-mono text-fs-body-sm tracking-mono" },
]

const SERVICE_STATUSES = Object.keys(SERVICE_STATUS) as (keyof typeof SERVICE_STATUS)[]
const RUN_STATUSES = (Object.keys(RUN_STATUS) as (keyof typeof RUN_STATUS)[]).filter((status) => status !== "stopped")

const SAMPLE_CONFIG = `{
  "service": {
    "id": "0b6f1c0e-6d0b-4f6e-9a55-3e1f6a2d9c11",
    "label": "humandbs-production"
  },
  "server": {
    "url": "https://zuke.example.jp",
    "token": "m3Zp0b1q8x7s2Kc5N4d9T6vYw1r0uJhGfEaLzXiOoPQ"
  }
}
`

const SAMPLE_DAYS = Array.from({ length: 30 }, (_, index) => `2026/12/${String(index + 1).padStart(2, "0")}`)
const SAMPLE_TIB = 1024 ** 4
const SAMPLE_POLICIES = [
  { key: "daily", name: "daily", of: 1, values: SAMPLE_DAYS.map((_, day) => (2.2 + day * 0.012) * SAMPLE_TIB) },
  // A policy that an owner added on the eleventh day.
  { key: "weekly", name: "weekly", of: 2, values: SAMPLE_DAYS.map((_, day) => day < 10 ? null : (1.4 + Math.floor((day - 10) / 7) * 0.05) * SAMPLE_TIB) },
  { key: "unplanned", name: "その他のポリシー", of: "left" as const, values: SAMPLE_DAYS.map(() => 0.6 * SAMPLE_TIB) },
]
const SAMPLE_LINES = [
  { key: "total", name: "合計", of: "total" as const, values: SAMPLE_DAYS.map((_, day) => SAMPLE_POLICIES.reduce((sum, line) => sum + (line.values[day] ?? 0), 0)) },
  ...SAMPLE_POLICIES,
]
const SAMPLE_SCALE = sizeScale(Math.max(...SAMPLE_LINES.flatMap((line) => line.values.flatMap((value) => value ?? []))))

/** A part of the catalog: a heading over samples. */
function Part({ title, lead, children }: { title: string, lead?: string, children: ReactNode }) {
  return (
    <Card>
      <SectionHeading>{title}</SectionHeading>
      {lead !== undefined && <div className="mt-2"><Lead>{lead}</Lead></div>}
      <div className="mt-4 flex flex-col gap-5">{children}</div>
    </Card>
  )
}

/** A sample with its name over it. */
function Sample({ name, children }: { name: string, children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="text-fs-label font-semibold text-ink-soft">{name}</div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}

export default function Design() {
  return (
    <Page>
      <div className="flex gap-6">
        <ArrowLink back to="/">Services</ArrowLink>
        <ArrowLink to="/destinations">Destinations</ArrowLink>
      </div>
      <Card padding="none">
        <div className="px-6 pt-6">
          <PageHeading>見た目の見本</PageHeading>
          <div className="mt-3">
            <Lead>
              db-portal と bsllmner-viewer の token と部品を、Zuke server の画面に合わせて並べた見本です。値はどれも見本で、この画面は開発のときだけ開けます。上の 1 行は現在の位置、下の 1 行は tab です。
            </Lead>
          </div>
        </div>
        <div className="mt-4 border-t border-border-soft px-3">
          <Tabs label="見本の画面" items={[{ label: "見た目の見本", to: "/_design", end: true }, { label: "別の画面", to: "/_design/other" }, { label: "印のある画面", to: "/_design/marked", mark: "確かめることがあります" }]} />
        </div>
      </Card>

      <Part title="色" lead="db-portal と bsllmner-viewer で同じ値です。画面は token の名前で色を指し、色の値を直接は書きません。">
        <div className="grid grid-cols-4 gap-6">
          {COLORS.map((group) => (
            <div key={group.group} className="flex flex-col gap-2">
              <div className="text-fs-label font-semibold text-ink-soft">{group.group}</div>
              {group.tokens.map((token) => (
                <div key={token.name} className="flex items-center gap-2.5">
                  <span className={cn("size-8 shrink-0 rounded-button border border-border-soft", token.swatch)} />
                  <span className="min-w-0">
                    <span className="block font-mono text-fs-label tracking-mono">{token.name}</span>
                    <span className="block text-fs-micro text-ink-soft">{token.use}</span>
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </Part>

      <Part title="文字" lead="日本語は Noto Sans JP、等幅は IBM Plex Mono です。サイズは 6 段階です。">
        <div className="flex flex-col gap-3">
          {TYPE.map((one) => (
            <div key={one.name} className="grid grid-cols-fact-row items-baseline gap-2.5">
              <span className="font-mono text-fs-label tracking-mono text-ink-soft">{one.name}</span>
              <span className={one.className}>{one.sample}</span>
            </div>
          ))}
        </div>
      </Part>

      <Part title="ボタン" lead="画面の主の操作は primary を 1 つだけ置きます。取り消せない操作は danger、表の行ごとの操作は quiet です。全てのボタンに icon を付け、文に「する」を付けません。">
        <Sample name="kind (sm)">
          <Button type="button" kind="primary" icon="plus">登録</Button>
          <Button type="button" icon="pencil">名前を変更</Button>
          <Button type="button" kind="danger" icon="rotate">token を再発行</Button>
          <Button type="button" kind="quiet" icon="user-minus">外す</Button>
          <Button type="button" icon="save" disabled>使えない</Button>
        </Sample>
        <Sample name="size: xs (表の行) / sm (Card の中) / md (form。入力欄と同じ高さ)">
          <Button type="button" size="xs" kind="quiet" icon="user-minus">外す</Button>
          <Button type="button" size="sm" icon="plus">招待リンクを作成</Button>
          <Button type="button" size="md" kind="primary" icon="plus">登録</Button>
        </Sample>
        <Sample name="リンクのボタン、icon だけのボタン">
          <ButtonLink to="/_design" kind="primary" icon="plus">サービスを登録</ButtonLink>
          <DownloadButton href="/_design" download="zuke.json">zuke.json をダウンロード</DownloadButton>
          <IconButton type="button" icon="arrow-up" label="上へ" />
          <IconButton type="button" icon="arrow-down" label="下へ" disabled />
        </Sample>
        <Sample name="確認してから行う操作 (押すと、画面の中に確認が出る)">
          <ConfirmButton label="token を再発行" icon="rotate" title="token を再発行しますか" confirm="再発行" fields={{}}>
            今の token を書いた実行の設定からは、結果を送れなくなります。この見本では、何も変わりません。
          </ConfirmButton>
          <ConfirmButton label="外す" icon="user-minus" kind="quiet" size="xs" title="watanabe を担当者から外しますか" confirm="外す" fields={{}}>
            外された人は、このサービスを見られなくなります。この見本では、何も変わりません。
          </ConfirmButton>
        </Sample>
      </Part>

      <Part title="状態" lead="状態は、色だけで伝えません。形と名前を必ず付けます。">
        <Sample name="サービスの状態 (重い順)">
          {SERVICE_STATUSES.map((status) => <ServiceStatusTag key={status} status={status} />)}
        </Sample>
        <Sample name="実行の結果">
          {RUN_STATUSES.map((status) => <RunStatusTag key={status} status={status} />)}
          <RunStatusTag status="running" stopped />
        </Sample>
        <Sample name="Tag (状態でない小さいラベル)">
          <Tag>まだログインしていません</Tag>
          <Tag>自分</Tag>
          <Tag>実行の設定に無い</Tag>
        </Sample>
      </Part>

      <Part title="操作の結果と注意書き" lead="操作の結果は、画面の上に 1 つ表示します。入力の誤りは、入力欄の下に表示します。">
        <Callout tone="ok" role="status">token を再発行しました。ホストの実行の設定を置き換えてください。</Callout>
        <Callout tone="critical" role="alert">ログインしたことのある担当者が他にいないので、外せません。</Callout>
        <Callout tone="warn">読み取り不可が 12 個あります。サイズは、実際より小さい可能性があります。</Callout>
        <Callout>
          まだ実行されていません。
          <TextLink to="/_design">導入</TextLink>
          の手順で、ホストに zuke を導入します。
        </Callout>
      </Part>

      <Part title="入力">
        <div className="grid grid-cols-2 items-start gap-8">
          <div className="flex flex-col gap-5">
            <TextField label="名前" name="sample-label" hint="100 文字までの 1 行で入力します。" defaultValue="humandbs-production" />
            <TextField label="名前 (断られたとき)" name="sample-error" defaultValue="" error="名前は、1 文字から 100 文字までで、改行を含めずに入力してください。" />
            <div className="flex items-start gap-2">
              <TextField label="追加する人の DDBJ account" name="sample-account" mono width="short" placeholder="ddbj-account" />
              <div className="pt-[1.6rem]"><Button type="button" size="md" icon="user-plus">担当者を追加</Button></div>
            </div>
          </div>
          <div className="flex flex-col gap-5">
            <ChoiceGroup legend="backup">
              <Choice name="sample-backup" value="yes" label="backup する" sub="ホストの directory を、保存先にコピーします。" defaultChecked />
              <Choice name="sample-backup" value="no" label="backup しない" sub="データを入力から作り直せるサービスです。" />
            </ChoiceGroup>
            <Check name="sample-check" value="no" label="backup が要らないサービスとして登録" sub="元データから作り直せるサービスなど" />
            <TextArea label="担当者への説明" name="sample-description" rows={3} hint="複数行の文は、書いたまま表示します。" defaultValue={"鍵は、管理者に依頼してください。\nサービスごとに発行します。"} />
          </div>
        </div>
        <div className="mt-8 flex flex-wrap items-start gap-4">
          <SelectField label="実行するとき" name="sample-when" width="narrow" defaultValue="">
            <option value="">全てのポリシー</option>
            <option value="daily">daily</option>
          </SelectField>
          <div className="min-w-64 flex-1">
            <TextField label="コマンド" name="sample-command" mono width="full" defaultValue="pg_dump -Fc mydb > /path/to/dump/mydb.dump" />
          </div>
          <TextField label="待つ時間の上限" name="sample-timeout" mono width="narrow" placeholder="1h" hint="空にすると 1h です。" />
          <TextArea label="環境変数" name="sample-env" mono rows={2} hint="1 行に 1 つ、名前=値 の形で入力します。" defaultValue={"TZ=Asia/Tokyo\nPGHOST=localhost"} />
        </div>
      </Part>

      <Part title="量" lead="容量のうち、使っている量は、bar で表示し、横に数を書きます。容量を超えた bar は、色が変わります。">
        <div className="flex flex-wrap items-center gap-8 text-fs-body-sm">
          {[[0, 100], [63.7, 100], [100, 100], [120, 100]].map(([value, max]) => (
            <div key={value} className="flex flex-col gap-1">
              <Meter value={value ?? 0} max={max ?? 0} label={`容量の ${value} % を使用`} />
              <span className="text-fs-label text-ink-soft">{`${formatSize((value ?? 0) * 1024 ** 4)} / ${formatSize((max ?? 0) * 1024 ** 4)}`}</span>
            </div>
          ))}
        </div>
      </Part>

      <Part title="内訳のある量" lead="容量を、何が使っているかに分けた bar です。分けたものの名前と量は、色の印と一緒に、横に書きます。色は 8 個で、ポリシーは、消しても色が変わりません。">
        <div className="flex max-w-md flex-col gap-2 text-fs-body-sm">
          <PartsMeter
            label="容量 100 TiB のうち、71.7 TiB を使う見積もり"
            max={100}
            parts={[
              { series: "other", value: 61, title: "他のサービス 61.0 TiB" },
              { series: "left", value: 1.2, title: "その他のポリシー 1.20 TiB" },
              { series: 1, value: 6.3, title: "daily 6.30 TiB" },
              { series: 2, value: 3.2, title: "weekly 3.20 TiB" },
            ]}
          />
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {Array.from({ length: 8 }, (_, index) => (
              <span key={index} className="inline-flex items-center gap-1.5">
                <Swatch series={index + 1} />
                {`ポリシー ${index + 1}`}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5">
              <Swatch series="other" />
              他のサービス
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Swatch series="left" />
              その他のポリシー
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Swatch series={null} />
              コピーしない
            </span>
          </div>
        </div>
      </Part>

      <Part title="移り変わりの図" lead="日ごとの値は、0 から始まる 1 本の軸に、線で描きます。合計は濃い線で、他の線の色は、ポリシーの色です。線の名前は右の端に置き、pointer を合わせると、その日の全ての値を表示します。値は、表でも見られます。">
        <div className="w-full">
          <LineChart
            label="見本の図 (直近 30 日)"
            positions={SAMPLE_DAYS}
            positionName="日"
            lines={SAMPLE_LINES}
            top={SAMPLE_SCALE.top}
            ticks={SAMPLE_SCALE.ticks}
            format={formatSize}
          />
        </div>
      </Part>

      <Part title="行ごとの違い" lead="2 つの文字の違いは、diff -u の形で表示します。- の行は前のものにだけある行、+ の行は後のものにだけある行です。違う行から離れた行は省きます。">
        <div className="w-full">
          <DiffBlock
            label="見本の違い"
            lines={[
              { kind: "skipped", text: "9" },
              { kind: "same", text: "      \"name\": \"daily\"," },
              { kind: "same", text: "      \"every\": \"1d\"," },
              { kind: "removed", text: "      \"keep_snapshots\": 14," },
              { kind: "added", text: "      \"keep_snapshots\": 30," },
              { kind: "same", text: "      \"sources\": [" },
              { kind: "skipped", text: "13" },
            ]}
          />
        </div>
      </Part>

      <Part title="表の中の入力" lead="表の行の中で値を変えるときは、label の無い小さい入力欄を使います。何の入力欄かは、読み上げ用の名前で伝えます。">
        <div className="flex flex-wrap items-center gap-3 text-fs-body-sm">
          <CellInput label="ポリシーの名前の見本" mono defaultValue="daily" />
          <CellInput label="数の見本" type="number" width="number" defaultValue={30} />
          <CellInput label="時刻の見本" type="time" width="time" mono defaultValue="03:40" />
          <CellInput label="断られた値の見本" mono invalid defaultValue="da ily" />
          <CellSelect label="選択の見本" defaultValue="b">
            <option value="a">上の directory に従う</option>
            <option value="b">daily (毎日、30 個)</option>
            <option value="c">コピーしない</option>
          </CellSelect>
        </div>
      </Part>

      <Part title="ホストに貼り付けるもの" lead="zuke.json、コマンド、招待リンクのように、そのままコピーして使う文字は、暗い block に置いて、コピーのボタンを付けます。">
        <CodeBlock label="実行の設定の見本">{SAMPLE_CONFIG}</CodeBlock>
        <CodeBlock label="scan のコマンドの見本">{"zuke scan --config <zuke.json の path> <directory>"}</CodeBlock>
      </Part>

      <Part title="名前と値" lead="1 つのものの項目は、名前と値の組を縦に並べます。値が無いところは、線を 1 本置きます。">
        <Facts>
          <Fact name="id"><Mono>0b6f1c0e-6d0b-4f6e-9a55-3e1f6a2d9c11</Mono></Fact>
          <Fact name="始めた時刻"><Instant iso="2026-12-22T19:00:00Z" /></Fact>
          <Fact name="終わった時刻"><Dash /></Fact>
          <Fact name="保存先に送った">
            {formatSize(2_684_354_560)}
            <Soft> (154 個)</Soft>
          </Fact>
          <Fact name="関連リンク"><ExternalLink href="https://github.com/dbcls/humandbs">humandbs の docs</ExternalLink></Fact>
        </Facts>
      </Part>

      <Part title="表" lead="数は右に寄せて、桁を揃えます。行の問題は、行の下に、表と同じ幅で表示します。">
        <Table caption="表の見本">
          <thead>
            <tr>
              <Th>開始</Th>
              <Th>ホスト</Th>
              <Th>結果</Th>
              <Th align="right">コピーした量</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            <Tr>
              <Td nowrap><Instant iso="2026-12-22T19:00:00Z" /></Td>
              <Td nowrap>a014</Td>
              <Td><RunStatusTag status="success" /></Td>
              <Td align="right">{formatSize(24_159_191_040)}</Td>
              <Td align="right"><Button type="button" size="xs" kind="quiet" icon="user-minus">外す</Button></Td>
            </Tr>
            <Tr joined>
              <Td nowrap><Instant iso="2026-12-21T19:00:00Z" /></Td>
              <Td nowrap>a014</Td>
              <Td><RunStatusTag status="failure" /></Td>
              <Td />
              <Td align="right"><Button type="button" size="xs" kind="quiet" icon="user-minus">外す</Button></Td>
            </Tr>
            <NoteRow span={5} tone="critical">put current/db/dump.sql.gz: connection reset by peer</NoteRow>
          </tbody>
        </Table>
        <EmptyNotice>まだ実行されていません。</EmptyNotice>
      </Part>

      <Part title="行が多い一覧" lead="左に絞り込み、表の上に並び替えと表示件数、表の上と下にページの移動を置きます。選択は、全てアドレスに書きます。">
        <RefinedList
          conditions={1}
          busy={false}
          pane={(
            <>
              <Conditions items={[{ about: "状態", value: "失敗", without: "/_design" }]} clear="/_design" />
              <RefineGroup label="状態">
                <RefineChoice name="sample-status" value="failure" checked count={2} onChange={() => undefined}><ServiceStatusTag status="failure" /></RefineChoice>
                <RefineChoice name="sample-status" value="success" checked={false} count={12} onChange={() => undefined}><ServiceStatusTag status="success" /></RefineChoice>
              </RefineGroup>
            </>
          )}
          tools={(
            <>
              <Chooser
                label="並び替え"
                options={[{ label: "状態", to: "/_design", chosen: true }, { label: "サイズ", to: "/_design?sort=size", chosen: false }]}
                beside={{ icon: "sort-desc", label: "昇順に変更", to: "/_design?order=asc" }}
              />
              <Chooser label="表示件数" options={[{ label: "20", to: "/_design", chosen: true }, { label: "50", to: "/_design?size=50", chosen: false }]} />
              <Pager page={2} perPage={20} total={120} />
            </>
          )}
          pages={<Pager page={2} perPage={20} total={120} />}
        >
          <Table caption="絞り込んだ表の見本">
            <thead>
              <tr>
                <Th>サービス名</Th>
                <Th>状態</Th>
              </tr>
            </thead>
            <tbody>
              <Tr>
                <Td><TextLink to="/_design">humandbs-production</TextLink></Td>
                <Td><ServiceStatusTag status="failure" /></Td>
              </Tr>
            </tbody>
          </Table>
        </RefinedList>
      </Part>
    </Page>
  )
}
