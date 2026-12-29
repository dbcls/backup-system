import type { ActualChange } from "~/estimate/actual"
import type { HeldByPolicy, PlanEstimate } from "~/estimate/plan-estimate"
import { formatNumber } from "~/format"
import { Button, Callout, CellInput, CellSelect, Icon, Mono, Swatch, Table, Td, Th, Tr } from "~/ui"

import type { Plan, Policy } from "../model"
import { everyLabel, MAX_EVERY_DAYS, MAX_KEEP_SNAPSHOTS, MAX_POLICIES, MAX_POLICY_NAME, minuteOf, minuteText, type PlanProblem, WEEKDAYS, WEEKLY } from "../names"
import { isBusy, quietFor, type QuietTimes, suggestedMinute } from "../schedule"
import type { PlanDestination } from "../screen-data"
import { type DraftAction, nextPolicy } from "./draft"
import { sizeText } from "./tree"

interface PoliciesProps {
  plan: Plan
  /** The policies as the screen read them: what is saved, or the first three of a new plan. */
  read: Policy[]
  estimate: PlanEstimate
  destinations: PlanDestination[]
  quiet: QuietTimes
  actual: ActualChange[]
  held: HeldByPolicy[]
  problems: PlanProblem[]
  dispatch: (action: DraftAction) => void
}

/** A whole number that was typed, or 0 for a text that is none: 0 is no value of any field here, and the plan says so. */
function numberOf(text: string): number {
  const value = Number(text)
  return text.trim() !== "" && Number.isInteger(value) ? value : 0
}

/** The policies whose data at a destination would stay behind: saved with a name and a destination that runs copied to, and now given another name or destination. */
function movedPolicies(plan: Plan, read: Policy[], held: HeldByPolicy[]): Policy[] {
  return read.filter((before) => {
    const now = plan.policies.find((one) => one.id === before.id)
    if (now === undefined || (now.name === before.name && now.destination === before.destination)) return false
    return held.some((row) => row.policy === before.name && row.destination === before.destination)
  })
}

/**
 * The policies of the plan, each with the values that an owner changes: its
 * name, when it copies, how many snapshots it keeps, and where it copies to.
 */
export function Policies({ plan, read, estimate, destinations, quiet, actual, held, problems, dispatch }: PoliciesProps) {
  const open = destinations.filter((one) => !one.closed)
  const only = open.length === 1 ? open[0]?.name ?? null : null
  const added = nextPolicy(plan, only, quietFor(quiet, only))
  const moved = movedPolicies(plan, read, held)

  return (
    <>
      <Table caption="ポリシー">
        <thead>
          <tr>
            <Th>名前</Th>
            <Th>写す間隔</Th>
            <Th>起動する時刻</Th>
            <Th>残す数</Th>
            <Th>保存先</Th>
            <Th />
          </tr>
        </thead>
        <tbody>
          {plan.policies.map((one, index) => {
            const mine = estimate.policies.find((each) => each.policy.id === one.id)
            const wrong = problems.some((problem) => problem.policy === one.id)
            const times = quietFor(quiet, one.destination)
            const others = plan.policies.filter((each) => each.id !== one.id).map((each) => each.startMinute)
            const suggestion = suggestedMinute(times, others, index)
            const host = mine?.hosts[0]
            const measured = actual.find((row) => row.policy === one.name && row.host === host)
            // A destination that is closed stays in the list of the policy that was saved with it.
            const saved = read.find((each) => each.id === one.id)?.destination ?? null
            const choosable = destinations.filter((each) => !each.closed || each.name === saved || each.name === one.destination)
            const change = (value: Partial<Omit<Policy, "id" | "slot" | "weekday">> & { weekday?: number }) => {
              dispatch({ type: "change-policy", id: one.id, change: value })
            }
            return (
              <Tr key={one.id}>
                <Td nowrap>
                  <span className="inline-flex items-center gap-1.5">
                    <Swatch series={one.slot} />
                    <CellInput label={`ポリシーの名前 (${index + 1} 行目)`} mono invalid={wrong} value={one.name} maxLength={MAX_POLICY_NAME} onChange={(event) => { change({ name: event.target.value }) }} />
                  </span>
                </Td>
                <Td nowrap>
                  <CellInput
                    label={`${one.name} の写す間隔の日数`}
                    type="number"
                    width="number"
                    min={1}
                    max={MAX_EVERY_DAYS}
                    value={one.everyDays === 0 ? "" : one.everyDays}
                    onChange={(event) => { change({ everyDays: numberOf(event.target.value) }) }}
                  />
                  {" 日"}
                  <span className="mt-0.5 block text-fs-label text-ink-soft">{everyLabel(one.everyDays)}</span>
                </Td>
                <Td nowrap>
                  <span className="flex flex-col items-start gap-1">
                    {one.everyDays === WEEKLY && (
                      <CellSelect label={`${one.name} の起動する曜日`} value={one.weekday ?? 0} onChange={(event) => { change({ weekday: Number(event.target.value) }) }}>
                        {WEEKDAYS.map((day, number) => <option key={day} value={number}>{day}</option>)}
                      </CellSelect>
                    )}
                    <CellInput
                      label={`${one.name} の起動する時刻`}
                      type="time"
                      width="time"
                      mono
                      required
                      value={minuteText(one.startMinute)}
                      onChange={(event) => {
                        const minute = minuteOf(event.target.value)
                        if (minute !== null) change({ startMinute: minute })
                      }}
                    />
                  </span>
                  {isBusy(times, one.startMinute) && (
                    <span className="mt-1 flex w-36 flex-col items-start gap-1 whitespace-normal">
                      <span className="flex items-start gap-1 text-fs-label leading-snug text-warn-fg">
                        <Icon name="triangle-alert" className="mt-[0.2em]" />
                        他のサービスの実行が多い時刻です
                      </span>
                      <Button type="button" size="xs" kind="quiet" onClick={() => { change({ startMinute: suggestion }) }}>{`${minuteText(suggestion)} にする`}</Button>
                    </span>
                  )}
                </Td>
                <Td nowrap>
                  <CellInput
                    label={`${one.name} の残す snapshot の数`}
                    type="number"
                    width="number"
                    min={1}
                    max={MAX_KEEP_SNAPSHOTS}
                    value={one.keepSnapshots === 0 ? "" : one.keepSnapshots}
                    onChange={(event) => { change({ keepSnapshots: numberOf(event.target.value) }) }}
                  />
                  {" 個"}
                  <span className="mt-0.5 block text-fs-label text-ink-soft">{`${formatNumber(one.everyDays * one.keepSnapshots)} 日分`}</span>
                </Td>
                <Td>
                  <CellSelect
                    label={`${one.name} の保存先`}
                    width="wide"
                    invalid={one.destination === null && (mine?.hosts.length ?? 0) > 0}
                    value={one.destination ?? ""}
                    onChange={(event) => { change({ destination: event.target.value === "" ? null : event.target.value }) }}
                  >
                    <option value="">選んでいません</option>
                    {choosable.map((each) => <option key={each.name} value={each.name}>{`${each.label}${each.closed ? " (新しく選べない)" : ""}`}</option>)}
                  </CellSelect>
                  <span className="mt-0.5 block text-fs-label text-ink-soft">
                    {`写す大きさ ${sizeText(mine?.usage.latestBytes ?? 0)}、1 日に変わる量 ${sizeText(mine?.usage.dailyChangeBytes ?? 0)}`}
                    {measured !== undefined && ` (実際は ${sizeText(measured.dailyBytes)})`}
                  </span>
                </Td>
                <Td align="right">
                  <Button type="button" size="xs" kind="quiet" aria-label={`消す (${index + 1} 行目のポリシー)`} onClick={() => { dispatch({ type: "remove-policy", id: one.id }) }}>消す</Button>
                </Td>
              </Tr>
            )
          })}
        </tbody>
      </Table>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          icon="plus"
          disabled={added === null}
          onClick={() => {
            if (added !== null) dispatch({ type: "add-policy", policy: added })
          }}
        >
          ポリシーを足す
        </Button>
        <span className="text-fs-label text-ink-soft">{`ポリシーは ${MAX_POLICIES} 個までです。起動する時刻は、ホストの時計の時刻です。`}</span>
      </div>

      {moved.length > 0 && (
        <div className="mt-3">
          <Callout tone="warn">
            {moved.map((one) => <Mono key={one.id}>{`${one.name} `}</Mono>)}
            の名前か保存先を変えました。保存して、ホストの実行の設定を置き換えると、zuke run が、新しい場所に全てを送り直します。前のデータは保存先に残ります。
          </Callout>
        </div>
      )}
    </>
  )
}
