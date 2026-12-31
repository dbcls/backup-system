import { dailyChange } from "~/estimate/usage"
import { formatNumber, formatSize } from "~/format"
import { Button, CellSelect, cn, Icon, IconButton, Mono, Soft, StatusTag, Swatch } from "~/ui"

import { type ChoiceMap, decidingChoice, directoryKey, type Policy } from "../model"
import { everyLabel } from "../names"
import { baseName, parentPath } from "../paths"
import type { DirectoryRow, PlanTree, TreeBranch } from "../screen-data"
import type { Chosen } from "./draft"

/** The branch of one directory of one tree, among the branches of every tree. */
export function branchKey(scanId: string, relative: string): string {
  return `${scanId}\n${relative}`
}

/** What a tree needs of the plan to draw the choice of each directory. */
export interface Choosing {
  choices: ChoiceMap
  policies: Policy[]
  /** The hosts whose directories each policy copies, by the id of the policy. */
  hosts: Map<string, string[]>
  /** True when the screen has directories of more than one host: a path alone does not name a directory then. */
  manyHosts: boolean
  onChoose: (host: string, path: string, chosen: Chosen) => void
}

/** A directory in the name of a control, for a reader who does not see where the control is. */
export function directoryName(choosing: Pick<Choosing, "manyHosts">, host: string, path: string): string {
  return choosing.manyHosts ? `${host} の ${path}` : path
}

const NOT_COPIED = "none"
const NOT_COPIED_LABEL = "コピーしない"

/** A size that an estimate worked out, which is not a whole number of bytes. */
export function sizeText(bytes: number): string {
  return formatSize(Math.round(bytes))
}

interface ChoiceSelectProps {
  host: string
  path: string
  /** True for a scanned directory: nothing in its tree is above it. */
  top: boolean
  choosing: Choosing
}

/**
 * What an owner chooses for one directory. The first entry is what the
 * directory does when the owner chooses nothing: it follows the directory
 * above. A policy that copies directories of another host cannot be chosen:
 * the place of a policy at a destination has no host in its name.
 */
export function ChoiceSelect({ host, path, top, choosing }: ChoiceSelectProps) {
  const { choices, policies, hosts, onChoose } = choosing
  const own = choices.get(directoryKey(host, path))
  const parent = parentPath(path)
  const above = parent === null ? undefined : decidingChoice(choices, host, parent)
  const nameOf = (id: string | null): string => policies.find((one) => one.id === id)?.name ?? NOT_COPIED_LABEL
  const follow = above === undefined && top ? NOT_COPIED_LABEL : `親と同じ (${nameOf(above?.policy ?? null)})`
  // Not copying is a choice of its own only under a directory that is copied.
  const canExclude = (above?.policy ?? null) !== null || own?.policy === null

  return (
    <CellSelect
      label={`${directoryName(choosing, host, path)} のポリシー`}
      width="full"
      value={own === undefined ? "" : own.policy ?? NOT_COPIED}
      onChange={(event) => {
        const value = event.target.value
        onChoose(host, path, value === "" ? undefined : value === NOT_COPIED ? null : value)
      }}
    >
      <option value="">{follow}</option>
      {policies.map((one) => {
        const other = (hosts.get(one.id) ?? []).find((each) => each !== host)
        return (
          <option key={one.id} value={one.id} disabled={other !== undefined && own?.policy !== one.id}>
            {`${one.name} (${everyLabel(one.everyDays)} / ${one.keepSnapshots} 世代)${other === undefined ? "" : ` ${other} で使用中`}`}
          </option>
        )
      })}
      {canExclude && <option value={NOT_COPIED}>{NOT_COPIED_LABEL}</option>}
    </CellSelect>
  )
}

/** The widths of the three columns on the right of a tree. The rows are not rows of a table: a directory deep in the tree is drawn inside the directories above it. */
const SIZE = "w-24 shrink-0 text-right tabular-nums"
const CHOICE = "ml-4 w-64 shrink-0"

interface TreeProps {
  tree: PlanTree
  branches: Record<string, TreeBranch>
  open: ReadonlySet<string>
  loading: ReadonlySet<string>
  failed: ReadonlySet<string>
  onToggle: (scanId: string, relative: string) => void
  onMore: (scanId: string, relative: string) => void
  choosing: Choosing
}

interface RowProps extends TreeProps {
  row: DirectoryRow
  top: boolean
}

function Row({ row, top, ...shared }: RowProps) {
  const { tree, branches, open, loading, failed, onToggle, onMore, choosing } = shared
  const key = branchKey(tree.scanId, row.relative)
  const isOpen = open.has(key)
  const branch = branches[key]
  const deciding = decidingChoice(choosing.choices, tree.host, row.path)
  const policy = choosing.policies.find((one) => one.id === deciding?.policy)
  const name = top ? row.path : `${baseName(row.path)}/`
  const shown = branch?.rows ?? []
  const hidden = branch === undefined ? 0 : branch.total - shown.length
  const hiddenSize = branch === undefined ? 0 : Math.max(0, branch.totalSize - shown.reduce((sum, one) => sum + one.size, 0))

  return (
    <li>
      <div className="flex items-center gap-3 border-b border-brand-soft py-1.5 pr-3 text-fs-body-sm">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {row.children > 0
            ? (
                <button
                  type="button"
                  aria-expanded={isOpen}
                  aria-label={`${directoryName(choosing, tree.host, row.path)} を${isOpen ? "閉じる" : "開く"}`}
                  onClick={() => { onToggle(tree.scanId, row.relative) }}
                  className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-tag text-ink-soft hover:bg-brand-soft hover:text-ink"
                >
                  <Icon name={isOpen ? "chevron-down" : "chevron-right"} />
                </button>
              )
            : <span className="inline-block size-5 shrink-0" />}
          <Swatch series={policy?.slot ?? null} />
          <span className={cn("min-w-0 break-all", top && "font-semibold")}><Mono>{name}</Mono></span>
          {row.unreadable > 0 && (
            <span className="shrink-0"><StatusTag tone="warning" mark="alert">{`読み取り不可 ${formatNumber(row.unreadable)} 個`}</StatusTag></span>
          )}
        </div>
        <div className={SIZE}>
          <span className="sr-only">サイズ </span>
          {formatSize(row.size)}
        </div>
        <div className={SIZE}>
          <span className="sr-only">変更量/日 </span>
          {sizeText(dailyChange(row))}
        </div>
        <div className={CHOICE}><ChoiceSelect host={tree.host} path={row.path} top={top} choosing={choosing} /></div>
      </div>
      {loading.has(key) && branch === undefined && <p className="py-1.5 pl-7 text-fs-label text-ink-soft">読み込み中…</p>}
      {failed.has(key) && <p role="alert" className="py-1.5 pl-7 text-fs-label text-critical-fg">読み込めませんでした。もう一度開いてください。</p>}
      {isOpen && branch !== undefined && (
        <ul className="ml-2.5 border-l border-border-soft pl-2.5">
          {shown.map((one) => <Row key={one.relative} {...shared} row={one} top={false} />)}
          {hidden > 0 && (
            <li className="flex flex-wrap items-center gap-3 border-b border-brand-soft py-1.5 pl-7 text-fs-label text-ink-soft">
              {`${formatNumber(shown.length)} / ${formatNumber(branch.total)} 個を表示中。残り ${formatNumber(hidden)} 個の合計は ${formatSize(hiddenSize)}`}
              <Button type="button" size="xs" kind="quiet" icon="chevron-down" disabled={loading.has(key)} aria-label={`次の 100 個を表示 (${directoryName(choosing, tree.host, row.path)})`} onClick={() => { onMore(tree.scanId, row.relative) }}>
                {loading.has(key) ? "読み込み中…" : "次の 100 個を表示"}
              </Button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

/** The directories of one scan result, as a tree that opens one directory at a time. */
export function Tree(props: TreeProps) {
  const { tree } = props
  return (
    <div>
      <div aria-hidden="true" className="flex items-center gap-3 bg-brand px-3 py-1.75 text-fs-body-sm font-semibold text-white">
        <div className="min-w-0 flex-1">directory</div>
        <div className={SIZE}>サイズ</div>
        <div className={SIZE}>変更量/日</div>
        <div className={CHOICE}>ポリシー</div>
      </div>
      <ul aria-label={`${tree.host} の ${tree.root} の directory`}>
        <Row {...props} row={tree.top} top />
      </ul>
    </div>
  )
}

interface UnknownProps {
  /** The directories that have a choice and that no scan result in use has. */
  directories: { host: string, path: string }[]
  choosing: Choosing
}

/**
 * The directories that an owner chose something for and that no scan result
 * in use has. Their choices stay: a directory can be on the host without
 * being in a result, as under a scan with `--depth`. The owner takes a choice
 * away here.
 */
export function UnknownDirectories({ directories, choosing }: UnknownProps) {
  if (directories.length === 0) return null
  return (
    <div>
      <p className="text-fs-body-sm text-ink-mid">サイズが分からないため、見積もりに含まれていません。コピーの対象には入ります。</p>
      <ul className="mt-3">
        {directories.map((one) => {
          const deciding = decidingChoice(choosing.choices, one.host, one.path)
          const policy = choosing.policies.find((each) => each.id === deciding?.policy)
          return (
            <li key={directoryKey(one.host, one.path)} className="flex items-center gap-3 border-b border-brand-soft py-1.5 text-fs-body-sm last:border-b-0">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <Swatch series={policy?.slot ?? null} />
                <span className="min-w-0 break-all">
                  <Mono>{one.host}</Mono>
                  <Soft>{" : "}</Soft>
                  <Mono>{one.path}</Mono>
                </span>
              </div>
              <div className={CHOICE}><ChoiceSelect host={one.host} path={one.path} top={false} choosing={choosing} /></div>
              <IconButton type="button" icon="close" label={`${directoryName({ manyHosts: true }, one.host, one.path)} の選択を解除`} onClick={() => { choosing.onChoose(one.host, one.path, undefined) }} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}
