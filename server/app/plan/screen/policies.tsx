import { Fragment, useState } from "react"

import type { ActualChange } from "~/estimate/actual"
import type { HeldByPolicy, PlanEstimate } from "~/estimate/plan-estimate"
import { formatNumber } from "~/format"
import { Button, Callout, CellInput, CellSelect, Icon, Mono, Swatch, Table, Td, TextField, Th, Tr } from "~/ui"

import type { Plan, Policy } from "../model"
import { DEFAULT_MAX_REMOVED, DETAIL_FIELDS, everyLabel, MAX_EVERY_DAYS, MAX_KEEP_SNAPSHOTS, MAX_POLICIES, MAX_POLICY_NAME, minuteOf, minuteText, type PlanProblem, problemOf, WEEKDAYS, WEEKLY } from "../names"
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

/**
 * A percentage that was typed: null for an empty box, and a number that no
 * percentage is for a text that is no whole number. The box is a box of text:
 * a box of numbers hands over an empty text for a text that is no number, and
 * says nothing when one such text follows another.
 */
function percentOf(text: string): number | null {
  const typed = text.trim()
  if (typed === "") return null
  return /^[0-9]{1,3}$/.test(typed) ? Number(typed) : -1
}

/** Whether the owner gave the policy a value that its row shows only when it is open. */
function hasDetail(one: Policy): boolean {
  return one.maxRemoved !== null || one.lockFile !== "" || one.credentialsFile !== ""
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
  // A policy that has one of the values of the open row starts open, so that a value that was typed is not out of sight.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(plan.policies.filter(hasDetail).map((one) => one.id)))
  // What is typed into the box of the percentage of each policy, while it is not what the plan has as a number.
  const [percents, setPercents] = useState<ReadonlyMap<string, string>>(new Map())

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
            const typeOf = (name: string | null) => destinations.find((each) => each.name === name)?.type ?? null
            const detailWrong = DETAIL_FIELDS.some((field) => problemOf(problems, { policy: one.id }, field) !== null)
            // A value that was refused is shown, whatever the owner closed.
            const open = detailWrong || opened.has(one.id)
            const setPercent = (text: string | null) => {
              setPercents((now) => {
                const next = new Map(now)
                if (text === null) next.delete(one.id)
                else next.set(one.id, text)
                return next
              })
            }
            const setOpen = (to: boolean) => {
              setOpened((now) => new Set(to ? [...now, one.id] : [...now].filter((id) => id !== one.id)))
            }
            // A row that an owner types into stays open after the value is no longer refused.
            const changeDetail = (value: Pick<Partial<Policy>, "maxRemoved" | "lockFile" | "credentialsFile">) => {
              setOpen(true)
              change(value)
            }
            return (
              <Fragment key={one.id}>
                <Tr>
                  <Td nowrap>
                    <span className="inline-flex items-center gap-1.5">
                      <Swatch series={one.slot} />
                      <CellInput label={`ポリシーの名前 (${index + 1} 行目)`} mono invalid={wrong} value={one.name} maxLength={MAX_POLICY_NAME} onChange={(event) => { change({ name: event.target.value }) }} />
                    </span>
                    <span className="mt-1.5 flex flex-col items-start gap-1">
                      <Button
                        type="button"
                        size="xs"
                        kind="quiet"
                        icon={open ? "chevron-down" : "chevron-right"}
                        aria-expanded={open}
                        aria-label={`詳しい設定 (${index + 1} 行目のポリシー)`}
                        onClick={() => {
                          // A row with a refused value cannot be closed, and the button leaves it as it is.
                          setOpen(detailWrong || !open)
                        }}
                      >
                        詳しい設定
                      </Button>
                      {!open && hasDetail(one) && <span className="text-fs-label text-ink-soft">変えています</span>}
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
                        <Button type="button" size="xs" kind="quiet" icon="clock" onClick={() => { change({ startMinute: suggestion }) }}>{`${minuteText(suggestion)} に変更`}</Button>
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
                      onChange={(event) => {
                        const name = event.target.value === "" ? null : event.target.value
                        // Only an S3 destination reads a key from a file.
                        change({ destination: name, ...(typeOf(name) === "s3" ? {} : { credentialsFile: "" }) })
                      }}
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
                    <Button
                      type="button"
                      size="xs"
                      kind="quiet"
                      icon="trash"
                      aria-label={`削除 (${index + 1} 行目のポリシー)`}
                      onClick={() => {
                        // The next policy that is added can get the id of this one, and starts closed and with nothing typed.
                        setOpen(false)
                        setPercent(null)
                        dispatch({ type: "remove-policy", id: one.id })
                      }}
                    >
                      削除
                    </Button>
                  </Td>
                </Tr>
                {open && (
                  <Tr>
                    <Td span={6}>
                      <div role="group" aria-label={`${one.name} の詳しい設定`} className="flex flex-wrap items-start gap-x-6 gap-y-3 pb-2 pl-5 whitespace-normal">
                        <TextField
                          label="消えるファイルの上限 (%)"
                          inputMode="numeric"
                          width="narrow"
                          autoComplete="off"
                          placeholder={String(DEFAULT_MAX_REMOVED)}
                          hint={`空にすると ${DEFAULT_MAX_REMOVED}% です。`}
                          value={percents.get(one.id) ?? (one.maxRemoved === null ? "" : String(one.maxRemoved))}
                          error={problemOf(problems, { policy: one.id }, "maxRemoved")}
                          onChange={(event) => {
                            setPercent(event.target.value)
                            changeDetail({ maxRemoved: percentOf(event.target.value) })
                          }}
                        />
                        <TextField
                          label="lock のファイル"
                          mono
                          width="short"
                          spellCheck={false}
                          autoComplete="off"
                          hint={(
                            <>
                              {"zuke run が、実行の間 lock するファイルです。空にすると、実行の設定と同じ directory の "}
                              <Mono>{`${one.name}.lock`}</Mono>
                              {" です。"}
                            </>
                          )}
                          value={one.lockFile}
                          error={problemOf(problems, { policy: one.id }, "lockFile")}
                          onChange={(event) => { changeDetail({ lockFile: event.target.value }) }}
                        />
                        {typeOf(one.destination) === "s3" && (
                          <TextField
                            label="鍵のファイル"
                            mono
                            width="short"
                            spellCheck={false}
                            autoComplete="off"
                            hint={(
                              <>
                                {"保存先の鍵を書いたファイルです。空にすると、実行の設定と同じ directory の "}
                                <Mono>{`${one.destination ?? ""}.credentials`}</Mono>
                                {" です。"}
                              </>
                            )}
                            value={one.credentialsFile}
                            error={problemOf(problems, { policy: one.id }, "credentialsFile")}
                            onChange={(event) => { changeDetail({ credentialsFile: event.target.value }) }}
                          />
                        )}
                        <p className="w-full text-fs-label leading-relaxed text-ink-soft">
                          1 回の実行で消えるファイルの数が、保存先にあるファイルの数に対して、上限の割合を超えると、zuke run は、保存先を変えずに、失敗として終わります。
                        </p>
                      </div>
                    </Td>
                  </Tr>
                )}
              </Fragment>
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
          ポリシーを追加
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
