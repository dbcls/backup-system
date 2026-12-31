import { useState } from "react"

import { Button, EmptyNotice, Icon, IconButton, SelectField, TextArea, TextField } from "~/ui"

import type { Command, Plan } from "../model"
import { DEFAULT_TIMEOUT, hasCronPercent, hasUncheckedPipe, MAX_COMMAND_LINE, MAX_COMMANDS, type PlanProblem, problemOf } from "../names"
import { canMove, type DraftAction, nextCommand } from "./draft"

interface CommandsProps {
  plan: Plan
  problems: PlanProblem[]
  dispatch: (action: DraftAction) => void
}

/** Whether the owner gave the command a value that it shows only when it is open. */
function hasDetail(one: Command): boolean {
  return one.cwd !== "" || one.env !== "" || one.timeout !== ""
}

/**
 * The commands that `zuke run` runs before it copies, in the order that they
 * run in. An owner types each as one line for a shell, as into a crontab.
 */
export function Commands({ plan, problems, dispatch }: CommandsProps) {
  const added = nextCommand(plan)
  // A command that has one of the values of its open part starts open, so that a value that was typed is not out of sight.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(plan.commands.filter(hasDetail).map((one) => one.id)))

  return (
    <>
      {plan.commands.length === 0
        ? <EmptyNotice>まだありません。</EmptyNotice>
        : (
            <ol>
              {plan.commands.map((one, index) => {
                const row = `事前コマンド (${index + 1} 行目)`
                const change = (value: Partial<Omit<Command, "id">>) => {
                  dispatch({ type: "change-command", id: one.id, change: value })
                }
                const wrong = (field: "line" | "cwd" | "env" | "timeout") => problemOf(problems, { command: one.id }, field)
                // A value that was refused is shown, whatever the owner closed.
                const refused = wrong("cwd") !== null || wrong("env") !== null || wrong("timeout") !== null
                const open = refused || opened.has(one.id)
                const setOpen = (to: boolean) => {
                  setOpened((now) => new Set(to ? [...now, one.id] : [...now].filter((id) => id !== one.id)))
                }
                // The part that an owner types into stays open after the value is empty again.
                const changeDetail = (value: Pick<Partial<Command>, "cwd" | "env" | "timeout">) => {
                  setOpen(true)
                  change(value)
                }
                return (
                  <li key={one.id} className="border-b border-border-soft py-3.5 first:pt-0">
                    <div role="group" aria-label={row} className="flex flex-col gap-3">
                      <div className="flex items-start gap-3">
                        <SelectField
                          label="ポリシー"
                          width="narrow"
                          value={one.policy ?? ""}
                          onChange={(event) => { change({ policy: event.target.value === "" ? null : event.target.value }) }}
                        >
                          <option value="">全てのポリシー</option>
                          {plan.policies.map((policy) => <option key={policy.id} value={policy.id}>{policy.name}</option>)}
                        </SelectField>
                        <div className="min-w-0 flex-1">
                          <TextField
                            label="コマンド"
                            mono
                            width="full"
                            maxLength={MAX_COMMAND_LINE}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="pg_dump -Fc mydb > /path/to/dump/mydb.dump"
                            value={one.line}
                            error={wrong("line")}
                            onChange={(event) => { change({ line: event.target.value }) }}
                          />
                        </div>
                        <div className="mt-[1.6rem] flex h-box items-center gap-1">
                          <IconButton type="button" icon="arrow-up" disabled={!canMove(plan.commands, one.id, -1)} label={`上へ (${index + 1} 行目のコマンド)`} onClick={() => { dispatch({ type: "move-command", id: one.id, by: -1 }) }} />
                          <IconButton type="button" icon="arrow-down" disabled={!canMove(plan.commands, one.id, 1)} label={`下へ (${index + 1} 行目のコマンド)`} onClick={() => { dispatch({ type: "move-command", id: one.id, by: 1 }) }} />
                          <IconButton
                            type="button"
                            icon="trash"
                            label={`削除 (${index + 1} 行目のコマンド)`}
                            onClick={() => {
                              // The next command that is added can get the id of this one, and starts closed.
                              setOpen(false)
                              dispatch({ type: "remove-command", id: one.id })
                            }}
                          />
                        </div>
                      </div>
                      {hasCronPercent(one.line) && (
                        <p className="flex items-start gap-1.5 text-fs-label leading-relaxed text-warn-fg">
                          <Icon name="triangle-alert" className="mt-[0.25em]" />
                          <span>% の前の \ は不要です。crontab と違い、\ もそのまま shell に渡ります。</span>
                        </p>
                      )}
                      {hasUncheckedPipe(one.line) && (
                        <p className="flex items-start gap-1.5 text-fs-label leading-relaxed text-warn-fg">
                          <Icon name="triangle-alert" className="mt-[0.25em]" />
                          <span>
                            pipe (|) の途中の失敗は検知できません。検知するには、先頭に
                            <code className="mx-1 font-mono tracking-mono">set -o pipefail;</code>
                            を付けるか (古い sh では使えません)、script にまとめてください。
                          </span>
                        </p>
                      )}
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="xs"
                          kind="quiet"
                          icon={open ? "chevron-down" : "chevron-right"}
                          aria-expanded={open}
                          aria-label={`詳細設定 (${index + 1} 行目のコマンド)`}
                          onClick={() => {
                            // A command with a refused value cannot be closed, and the button leaves it as it is.
                            setOpen(refused || !open)
                          }}
                        >
                          詳細設定
                        </Button>
                        {!open && hasDetail(one) && <span className="text-fs-label text-ink-soft">変更あり</span>}
                      </div>
                      {open && (
                        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                          <TextField
                            label="作業 directory"
                            mono
                            width="short"
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="/path/to/directory"
                            value={one.cwd}
                            error={wrong("cwd")}
                            onChange={(event) => { changeDetail({ cwd: event.target.value }) }}
                          />
                          <TextField
                            label="timeout"
                            mono
                            width="narrow"
                            spellCheck={false}
                            autoComplete="off"
                            placeholder={DEFAULT_TIMEOUT}
                            value={one.timeout}
                            error={wrong("timeout")}
                            onChange={(event) => { changeDetail({ timeout: event.target.value.trim() }) }}
                          />
                          <div className="min-w-64 flex-1">
                            <TextArea
                              label="環境変数"
                              mono
                              width="full"
                              rows={2}
                              spellCheck={false}
                              placeholder="TZ=Asia/Tokyo"
                              hint="1 行に 1 つ、名前=値 の形で入力します。"
                              value={one.env}
                              error={wrong("env")}
                              onChange={(event) => { changeDetail({ env: event.target.value }) }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          icon="plus"
          disabled={added === null}
          onClick={() => {
            if (added !== null) dispatch({ type: "add-command", command: added })
          }}
        >
          コマンドを追加
        </Button>
        {added === null && <span className="text-fs-label text-ink-soft">{`コマンドは ${MAX_COMMANDS} 個までです。`}</span>}
      </div>
    </>
  )
}
