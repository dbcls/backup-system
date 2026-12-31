import { Button, EmptyNotice, Icon, IconButton, SelectField, TextArea, TextField } from "~/ui"

import type { Command, Plan } from "../model"
import { DEFAULT_TIMEOUT, hasCronPercent, hasUncheckedPipe, MAX_COMMAND_LINE, MAX_COMMANDS, type PlanProblem, problemOf } from "../names"
import { canMove, type DraftAction, nextCommand } from "./draft"

interface CommandsProps {
  plan: Plan
  problems: PlanProblem[]
  dispatch: (action: DraftAction) => void
}

/**
 * The commands that `zuke run` runs before it copies, in the order that they
 * run in. An owner types each as one line for a shell, as into a crontab.
 */
export function Commands({ plan, problems, dispatch }: CommandsProps) {
  const added = nextCommand(plan)

  return (
    <>
      {plan.commands.length === 0
        ? <EmptyNotice>コピーの前に実行するコマンドは、ありません。</EmptyNotice>
        : (
            <ol>
              {plan.commands.map((one, index) => {
                const row = `コピーの前のコマンド (${index + 1} 行目)`
                const change = (value: Partial<Omit<Command, "id">>) => {
                  dispatch({ type: "change-command", id: one.id, change: value })
                }
                const wrong = (field: "line" | "cwd" | "env" | "timeout") => problemOf(problems, { command: one.id }, field)
                return (
                  <li key={one.id} className="border-b border-brand-soft py-4 first:pt-0 last:border-b-0 last:pb-0">
                    <div role="group" aria-label={row} className="flex flex-col gap-3">
                      <div className="flex items-start gap-3">
                        <SelectField
                          label="実行するとき"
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
                          <Button type="button" size="xs" kind="quiet" icon="trash" aria-label={`削除 (${index + 1} 行目のコマンド)`} onClick={() => { dispatch({ type: "remove-command", id: one.id }) }}>削除</Button>
                        </div>
                      </div>
                      {hasCronPercent(one.line) && (
                        <p className="flex items-start gap-1.5 text-fs-label leading-relaxed text-warn-fg">
                          <Icon name="triangle-alert" className="mt-[0.25em]" />
                          <span>
                            crontab は % の前に \ を書きますが、ここでは書きません。cron と違い、\ を取り除かずに shell に渡すので、引用符の中の \ は、そのまま残ります。
                          </span>
                        </p>
                      )}
                      {hasUncheckedPipe(one.line) && (
                        <p className="flex items-start gap-1.5 text-fs-label leading-relaxed text-warn-fg">
                          <Icon name="triangle-alert" className="mt-[0.25em]" />
                          <span>
                            pipe (|) の途中のコマンドが失敗しても、最後のコマンドが成功すれば、zuke run は写し始めます。途中の失敗で止めるには、行の先頭に
                            <code className="mx-1 font-mono tracking-mono">set -o pipefail;</code>
                            を書くか (古い sh では使えません)、ホストの script に書いて、script を呼びます。
                          </span>
                        </p>
                      )}
                      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
                        <TextField
                          label="実行する directory"
                          mono
                          width="short"
                          spellCheck={false}
                          autoComplete="off"
                          hint="空にすると、zuke を起動した directory です。"
                          value={one.cwd}
                          error={wrong("cwd")}
                          onChange={(event) => { change({ cwd: event.target.value }) }}
                        />
                        <TextField
                          label="待つ時間の上限"
                          mono
                          width="narrow"
                          spellCheck={false}
                          autoComplete="off"
                          placeholder={DEFAULT_TIMEOUT}
                          hint={`空にすると ${DEFAULT_TIMEOUT} です。`}
                          value={one.timeout}
                          error={wrong("timeout")}
                          onChange={(event) => { change({ timeout: event.target.value.trim() }) }}
                        />
                        <div className="min-w-64 flex-1">
                          <TextArea
                            label="環境変数"
                            mono
                            width="full"
                            rows={2}
                            spellCheck={false}
                            placeholder="TZ=Asia/Tokyo"
                            hint="1 行に 1 つ、名前=値 の形で入力します。秘密は入力しません。"
                            value={one.env}
                            error={wrong("env")}
                            onChange={(event) => { change({ env: event.target.value }) }}
                          />
                        </div>
                      </div>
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
        <span className="text-fs-label text-ink-soft">{`コマンドは ${MAX_COMMANDS} 個までです。zuke run --dry-run は、コマンドを実行しません。`}</span>
      </div>
    </>
  )
}
