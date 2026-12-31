import { useCallback, useMemo, useReducer, useState } from "react"
import { data, Form, redirect } from "react-router"

import { getDb } from "~/db/client.server"
import { estimatePlan } from "~/estimate/plan-estimate"
import { formatNumber, formatSize } from "~/format"
import { parsePlanForm } from "~/plan/form.server"
import { choiceMap, directoryKey, type Plan } from "~/plan/model"
import { type PlanProblem, problemsOf } from "~/plan/names"
import { compareByBytes } from "~/plan/paths"
import { deleteScan, savePlan } from "~/plan/plan.server"
import { Commands } from "~/plan/screen/commands"
import { type DraftAction, draftReducer, isChanged } from "~/plan/screen/draft"
import { Estimates } from "~/plan/screen/estimates"
import { Policies } from "~/plan/screen/policies"
import { branchKey, type Choosing, Tree, UnknownDirectories } from "~/plan/screen/tree"
import type { DirectoryRow, PlanScreen, TreeBranch } from "~/plan/screen-data"
import { planScreen } from "~/plan/screen.server"
import { ownedService } from "~/services/access.server"
import { ArrowLink, Button, ButtonLink, Callout, Card, ConfirmButton, Instant, Lead, Mono, SectionHeading, StatusTag, Table, Td, Th, Tr } from "~/ui"

import type { Route } from "./+types/service-plan"

/**
 * The screen that `zuke scan` sends the owner to: the directories that were
 * scanned, the policies that copy them, and what the plan is estimated to
 * hold and to cost at each destination.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const { service } = await ownedService(request, params.id)
  return { serviceId: service.id, ...await planScreen(getDb(), service.id) }
}

type Answer =
  | { kind: "problems", problems: PlanProblem[] }
  | { kind: "stale" }
  | { kind: "scan-removed" }
  | { kind: "refused", message: string }

export async function action({ request, params }: Route.ActionArgs) {
  const { actor, service } = await ownedService(request, params.id)
  const db = getDb()
  const form = await request.formData()
  switch (form.get("intent")) {
    case "save": {
      const sent = parsePlanForm(form)
      if (sent === null) return data<Answer>({ kind: "refused", message: "入力内容を読み取れませんでした。画面を再読み込みしてください。" }, { status: 400 })
      const outcome = await savePlan(db, actor, service.id, sent.revision, sent.plan)
      if (outcome.saved) return redirect(`/services/${service.id}/setup`)
      if (outcome.stale) return data<Answer>({ kind: "stale" }, { status: 409 })
      return data<Answer>({ kind: "problems", problems: outcome.problems }, { status: 400 })
    }
    case "delete-scan": {
      const scanId = form.get("scanId")
      if (typeof scanId !== "string" || !await deleteScan(db, service.id, scanId)) {
        return data<Answer>({ kind: "refused", message: "この scan 結果は、すでに削除されています。" }, { status: 410 })
      }
      return data<Answer>({ kind: "scan-removed" })
    }
    default:
      return data<Answer>({ kind: "refused", message: "操作を受け付けられませんでした。" }, { status: 400 })
  }
}

type Screen = PlanScreen & { serviceId: string }

/** The directories that the screen has the rows of, by host and absolute path. */
function knownRows(screen: Screen, branches: Record<string, TreeBranch>): Map<string, DirectoryRow> {
  const known = new Map<string, DirectoryRow>()
  for (const row of screen.chosen) known.set(directoryKey(row.host, row.path), row)
  for (const tree of screen.trees) {
    known.set(directoryKey(tree.host, tree.top.path), tree.top)
    for (const [key, branch] of Object.entries(branches)) {
      if (!key.startsWith(`${tree.scanId}\n`)) continue
      for (const row of branch.rows) known.set(directoryKey(tree.host, row.path), row)
    }
  }
  return known
}

function firstBranches(screen: Screen): Record<string, TreeBranch> {
  return Object.fromEntries(screen.trees.flatMap((tree) =>
    Object.entries(tree.branches).map(([relative, branch]) => [branchKey(tree.scanId, relative), branch])))
}

function withRows(branch: TreeBranch, more: TreeBranch): TreeBranch {
  const have = new Set(branch.rows.map((row) => row.relative))
  const rows = [...branch.rows, ...more.rows.filter((row) => !have.has(row.relative))]
    .sort((a, b) => compareByBytes(a.relative, b.relative))
  return { rows, total: more.total, totalSize: more.totalSize, next: more.next }
}

type Branches = Record<string, TreeBranch>

interface WorkspaceProps {
  screen: Screen
  plan: Plan
  read: Plan
  /** The revision of the plan that `read` is. The screen is given a newer one when another owner saved and this screen read again. */
  revision: number
  dispatch: (action: DraftAction) => void
  /** The branches that the owner opened, which the screen around keeps. */
  fetched: Branches
  setFetched: (change: (now: Branches) => Branches) => void
  answer: Answer | undefined
}

/**
 * The parts of the screen that work with the trees. It is made again when the
 * scan results change. The plan that the owner is changing, and the branches
 * that the owner opened, are kept by the screen around it: a directory that
 * was chosen deep in a tree keeps its numbers when another scan result is
 * removed.
 */
function Workspace({ screen, plan, read, revision, dispatch, fetched, setFetched, answer }: WorkspaceProps) {
  const first = useMemo(() => firstBranches(screen), [screen])
  // A branch that the owner opened or added to has more than the one that the screen was given.
  const branches = useMemo(() => ({ ...first, ...fetched }), [first, fetched])
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(Object.keys(first)))
  const [loading, setLoading] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())

  const fetchBranch = useCallback(async (scanId: string, relative: string, offset: number) => {
    const key = branchKey(scanId, relative)
    const without = (set: ReadonlySet<string>) => new Set([...set].filter((one) => one !== key))
    setLoading((now) => new Set(now).add(key))
    setFailed(without)
    try {
      const address = `/services/${screen.serviceId}/plan/directories?scan=${scanId}&under=${encodeURIComponent(relative)}&offset=${offset}`
      const response = await fetch(address, { headers: { Accept: "application/json" } })
      if (!response.ok) throw new Error(`the status is ${response.status}`)
      const more = await response.json() as TreeBranch
      setFetched((now) => {
        const held = now[key] ?? first[key]
        return { ...now, [key]: held === undefined ? more : withRows(held, more) }
      })
      setOpen((now) => new Set(now).add(key))
    } catch {
      setFailed((now) => new Set(now).add(key))
    } finally {
      setLoading(without)
    }
  }, [screen.serviceId, first, setFetched])

  const toggle = useCallback((scanId: string, relative: string) => {
    const key = branchKey(scanId, relative)
    if (open.has(key)) {
      setOpen(new Set([...open].filter((one) => one !== key)))
    } else if (branches[key] !== undefined) {
      setOpen(new Set(open).add(key))
    } else {
      void fetchBranch(scanId, relative, 0)
    }
  }, [open, branches, fetchBranch])

  const more = useCallback((scanId: string, relative: string) => {
    void fetchBranch(scanId, relative, branches[branchKey(scanId, relative)]?.next ?? 0)
  }, [branches, fetchBranch])

  const known = useMemo(() => knownRows(screen, branches), [screen, branches])
  const shown = useMemo(
    () => screen.destinations.filter((one) => !one.closed || plan.policies.some((policy) => policy.destination === one.name)),
    [screen.destinations, plan.policies],
  )
  const estimate = useMemo(() => estimatePlan({
    plan,
    scanned: screen.trees.map((tree) => ({ host: tree.host, path: tree.root })),
    numbersOf: (host, path) => known.get(directoryKey(host, path)),
    destinations: shown,
    held: screen.held,
  }), [plan, screen.trees, screen.held, known, shown])

  const choosing: Choosing = useMemo(() => ({
    choices: choiceMap(plan.choices),
    policies: plan.policies,
    hosts: new Map(estimate.policies.map((one) => [one.policy.id, one.hosts])),
    manyHosts: new Set([...screen.trees.map((tree) => tree.host), ...plan.choices.map((one) => one.host)]).size > 1,
    onChoose: (host, path, chosen) => {
      dispatch({ type: "choose", host, path, chosen })
    },
  }), [plan, estimate.policies, screen.trees, dispatch])

  const problems = problemsOf(plan)
  const refused = answer?.kind === "problems" ? answer.problems : []
  const listed = problems.length > 0 ? problems : refused
  // Two policies of one name are each told the same thing, which is written once.
  const messages = [...new Set(listed.map((one) => one.message))]
  const changed = isChanged(read, plan)

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_20rem] items-start gap-4">
      <div className="flex min-w-0 flex-col gap-4">
        {screen.trees.map((tree) => {
          const scan = screen.scans.find((one) => one.id === tree.scanId)
          return (
            <Card key={tree.scanId}>
              <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
                <SectionHeading><span className="break-all">{`${tree.host}:${tree.root}`}</span></SectionHeading>
                {scan?.depth != null && <span className="text-fs-body-sm text-ink-soft">{`${formatNumber(scan.depth)} 階層まで scan 済み`}</span>}
              </div>
              <div className="mt-3.5">
                <Tree tree={tree} branches={branches} open={open} loading={loading} failed={failed} onToggle={toggle} onMore={more} choosing={choosing} />
              </div>
            </Card>
          )
        })}

        {estimate.unknown.length > 0 && (
          <Card>
            <SectionHeading>scan 結果に無い directory</SectionHeading>
            <div className="mt-2">
              <UnknownDirectories directories={estimate.unknown} choosing={choosing} />
            </div>
          </Card>
        )}

        <Card>
          <SectionHeading>ポリシー</SectionHeading>
          <div className="mt-3.5">
            <Policies
              plan={plan}
              read={read.policies}
              estimate={estimate}
              destinations={screen.destinations}
              quiet={screen.quiet}
              actual={screen.actual}
              held={screen.held}
              problems={listed}
              dispatch={dispatch}
            />
          </div>
        </Card>

        <Card>
          <SectionHeading>事前コマンド</SectionHeading>
          <div className="mt-2">
            <Lead>DB の dump など、コピーの前に上から順に実行するコマンドです。1 つでも失敗すると、コピーを中止します。password などの機密情報は書かず、ホストのファイル (~/.pgpass など) に置いてください。</Lead>
          </div>
          <div className="mt-4">
            <Commands plan={plan} problems={listed} dispatch={dispatch} />
          </div>
        </Card>

        {/* The page is long: what can be saved, and why it cannot, stay in sight at its foot. */}
        <div data-sticky-foot="" className="sticky bottom-0 z-10 -mx-1 -mb-4 bg-surface-subtle px-1 pb-4">
          <Card>
            {answer?.kind === "stale" && (
              <div className="mb-3">
                <Callout tone="critical" role="alert">別の担当者が先に保存しました。画面を再読み込みしてから、もう一度変更してください。</Callout>
              </div>
            )}
            {listed.length > 0 && (
              <div className="mb-3">
                <Callout tone="critical" role={problems.length === 0 ? "alert" : undefined}>
                  <p>保存できません。次の点を直してください。</p>
                  <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5">
                    {messages.map((message) => <li key={message}>{message}</li>)}
                  </ul>
                </Callout>
              </div>
            )}
            <Form method="post" className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <input type="hidden" name="intent" value="save" />
              <input type="hidden" name="revision" value={revision} />
              <input type="hidden" name="plan" value={JSON.stringify(plan)} />
              <Button kind="primary" size="md" icon="save" disabled={problems.length > 0}>保存</Button>
              <span className="text-fs-body-sm text-ink-soft">
                {screen.saved === null
                  ? "未保存"
                  : (
                      <>
                        {"最後の保存: "}
                        <Instant iso={screen.saved.at} />
                        {` (${screen.saved.by})`}
                      </>
                    )}
              </span>
              {changed && <StatusTag tone="warning" mark="alert">未保存の変更あり</StatusTag>}
            </Form>
            <p className="mt-2 text-fs-label text-ink-soft">保存後、ホストの zuke.json と crontab を更新すると反映されます。</p>
          </Card>
        </div>
      </div>

      <div className="sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto">
        <Card>
          <SectionHeading>見積もり</SectionHeading>
          <div className="mt-3">
            <Estimates destinations={shown} estimate={estimate} rate={screen.rate} priceLists={screen.priceLists} />
          </div>
        </Card>
      </div>
    </div>
  )
}

export default function ServicePlan({ loaderData, actionData }: Route.ComponentProps) {
  const screen = loaderData
  const under = `/services/${screen.serviceId}`
  // The plan as the screen read it. A save leaves the screen, so this stays what the owner started from.
  const [read] = useState<Plan>(() => ({ policies: screen.policies, choices: screen.choices, commands: screen.commands }))
  // The revision of what the owner started from. The screen reads again after a scan result is removed, and a
  // revision that another owner made by then is not the one of the plan that is being changed here.
  const [revision] = useState(screen.revision)
  const [plan, dispatch] = useReducer(draftReducer, read)
  const [fetched, setFetched] = useState<Branches>({})
  // The trees are made again when the scan results change. The plan that the owner is changing stays.
  const stamp = screen.scans.map((one) => `${one.id} ${one.asideFor ?? ""}`).join("\n")
  // A plan that has no scan result any more still has its policies and its choices, saved or not.
  const hasPlan = screen.scans.length > 0 || screen.revision > 0 || isChanged(read, plan)

  return (
    <>
      {actionData?.kind === "refused" && <Callout tone="critical" role="alert">{actionData.message}</Callout>}
      {actionData?.kind === "scan-removed" && <Callout tone="ok" role="status">scan 結果を削除しました。</Callout>}

      <Card>
        <div className="flex items-center justify-between gap-4">
          <SectionHeading>scan 結果</SectionHeading>
          {screen.scans.length > 0 && <ArrowLink to={`${under}/setup#scan`}>scan の手順</ArrowLink>}
        </div>
        {screen.scans.length === 0
          ? (
              <div className="mt-3 flex flex-col items-start gap-3">
                <p className="text-fs-body-sm text-ink-mid">まだありません。ホストで scan を実行してください。</p>
                <ButtonLink to={`${under}/setup#scan`} kind="primary" size="md" icon="arrow-right">scan の手順へ進む</ButtonLink>
              </div>
            )
          : (
              <>
                <div className="mt-3.5">
                  <Table caption="scan 結果">
                    <thead>
                      <tr>
                        <Th>ホスト</Th>
                        <Th>directory</Th>
                        <Th>日時</Th>
                        <Th align="right">directory 数</Th>
                        <Th align="right">サイズ</Th>
                        <Th />
                      </tr>
                    </thead>
                    <tbody>
                      {screen.scans.map((one) => (
                        <Tr key={one.id} middle={one.asideFor === null && one.unreadable === 0}>
                          <Td nowrap>{one.host}</Td>
                          <Td>
                            <span className="break-all"><Mono>{one.root}</Mono></span>
                            {one.asideFor !== null && (
                              <span className="mt-0.5 block text-fs-label text-ink-soft">
                                {"より新しい "}
                                <Mono>{one.asideFor}</Mono>
                                {" の scan 結果に含まれるため、使用しません。"}
                              </span>
                            )}
                            {one.unreadable > 0 && (
                              <span className="mt-0.5 block text-fs-label text-warn-fg">
                                {`読み取り不可が ${formatNumber(one.unreadable)} 個あります。サイズは、実際より小さい可能性があります。`}
                              </span>
                            )}
                          </Td>
                          <Td nowrap><Instant iso={one.scannedAt} /></Td>
                          <Td align="right">{formatNumber(one.directories)}</Td>
                          <Td align="right">{formatSize(one.size)}</Td>
                          <Td align="right">
                            <ConfirmButton
                              label="削除"
                              icon="trash"
                              kind="quiet"
                              size="xs"
                              title="scan 結果を削除しますか"
                              confirm="削除"
                              fields={{ intent: "delete-scan", scanId: one.id }}
                            >
                              {`${one.host}:${one.root} の scan 結果を削除します。選んだポリシーと、ホストのデータは残ります。`}
                            </ConfirmButton>
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              </>
            )}
      </Card>

      {hasPlan && <Workspace key={stamp} screen={screen} plan={plan} read={read} revision={revision} dispatch={dispatch} fetched={fetched} setFetched={setFetched} answer={actionData} />}
    </>
  )
}
