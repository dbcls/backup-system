/**
 * The plan as the screen holds it while an owner changes it. Nothing here is
 * saved until the owner saves.
 */

import { type Choice, type Command, inRunOrder, type Plan, type Policy } from "../model"
import { freeName, MAX_COMMANDS, MAX_POLICIES, WEEKLY } from "../names"
import type { Quiet } from "../schedule"
import { suggestedMinute } from "../schedule"

/** What an owner chooses for a directory: a policy by its id, null for not copying it, or undefined for following the directory above. */
export type Chosen = string | null | undefined

export type DraftAction =
  | { type: "choose", host: string, path: string, chosen: Chosen }
  | { type: "change-policy", id: string, change: Partial<Omit<Policy, "id" | "slot" | "weekday">> & { weekday?: number } }
  | { type: "add-policy", policy: Policy }
  | { type: "remove-policy", id: string }
  | { type: "add-command", command: Command }
  | { type: "change-command", id: string, change: Partial<Omit<Command, "id">> }
  /** Moves a command one place up (`-1`) or down (`1`) among the commands that run for the same policies. */
  | { type: "move-command", id: string, by: -1 | 1 }
  | { type: "remove-command", id: string }

function withChoice(choices: Choice[], host: string, path: string, chosen: Chosen): Choice[] {
  const rest = choices.filter((one) => one.host !== host || one.path !== path)
  return chosen === undefined ? rest : [...rest, { host, path, policy: chosen }]
}

export function draftReducer(plan: Plan, action: DraftAction): Plan {
  switch (action.type) {
    case "choose":
      return { ...plan, choices: withChoice(plan.choices, action.host, action.path, action.chosen) }
    case "change-policy":
      return {
        ...plan,
        policies: plan.policies.map((one) => {
          if (one.id !== action.id) return one
          const changed = { ...one, ...action.change }
          // Only a policy that runs once a week has a day of the week.
          return { ...changed, weekday: changed.everyDays === WEEKLY ? changed.weekday ?? 0 : null }
        }),
      }
    case "add-policy":
      return plan.policies.length >= MAX_POLICIES ? plan : { ...plan, policies: [...plan.policies, action.policy] }
    case "remove-policy":
      return {
        policies: plan.policies.filter((one) => one.id !== action.id),
        // The directories of the policy follow the directories above them again.
        choices: plan.choices.filter((one) => one.policy !== action.id),
        // A command of the policy alone has nothing left to run before.
        commands: plan.commands.filter((one) => one.policy !== action.id),
      }
    case "add-command":
      return plan.commands.length >= MAX_COMMANDS ? plan : { ...plan, commands: inRunOrder([...plan.commands, action.command], plan.policies) }
    case "change-command":
      return { ...plan, commands: inRunOrder(plan.commands.map((one) => one.id === action.id ? { ...one, ...action.change } : one), plan.policies) }
    case "move-command":
      return { ...plan, commands: moved(plan.commands, action.id, action.by) }
    case "remove-command":
      return { ...plan, commands: plan.commands.filter((one) => one.id !== action.id) }
  }
}

/** The commands with one of them changing places with its neighbor that runs for the same policies. At the end of its group it stays. */
function moved(commands: Command[], id: string, by: -1 | 1): Command[] {
  const from = commands.findIndex((one) => one.id === id)
  const to = from + by
  const one = commands[from]
  const other = commands[to]
  if (one === undefined || other === undefined) return commands
  // The commands for every policy run first, whatever their places are: a command stays in its group.
  if (one.policy !== other.policy) return commands
  return commands.map((each, index) => index === from ? other : index === to ? one : each)
}

/** Whether a command can change places with the neighbor on that side. */
export function canMove(commands: Command[], id: string, by: -1 | 1): boolean {
  return moved(commands, id, by) !== commands
}

/** A command to add to the plan, for the runs of every policy, with nothing typed yet. Null when the plan is full. */
export function nextCommand(plan: Plan): Command | null {
  if (plan.commands.length >= MAX_COMMANDS) return null
  const ids = new Set(plan.commands.map((one) => one.id))
  const number = Array.from({ length: MAX_COMMANDS * 2 }, (_, index) => index + 1).find((one) => !ids.has(`new-${one}`)) ?? 0
  return { id: `new-${number}`, policy: null, line: "", cwd: "", env: "", timeout: "" }
}

/**
 * A policy to add to the plan: with a name and a color that no policy of the
 * plan has, and a start time that is quiet. Null when the plan is full.
 */
export function nextPolicy(plan: Plan, destination: string | null, quiet: Quiet): Policy | null {
  const slots = new Set(plan.policies.map((one) => one.slot))
  const slot = Array.from({ length: MAX_POLICIES }, (_, index) => index + 1).find((one) => !slots.has(one))
  if (slot === undefined) return null
  const ids = new Set(plan.policies.map((one) => one.id))
  const number = Array.from({ length: MAX_POLICIES * 2 }, (_, index) => index + 1).find((one) => !ids.has(`new-${one}`)) ?? 0
  return {
    id: `new-${number}`,
    name: freeName("policy", new Set(plan.policies.map((one) => one.name))),
    everyDays: 1,
    keepSnapshots: 30,
    destination,
    startMinute: suggestedMinute(quiet, plan.policies.map((one) => one.startMinute), plan.policies.length),
    weekday: null,
    slot,
    maxRemoved: null,
    lockFile: "",
    credentialsFile: "",
  }
}

function sameChoices(a: Choice[], b: Choice[]): boolean {
  const key = (one: Choice) => JSON.stringify([one.host, one.path, one.policy])
  const left = a.map(key).sort()
  const right = b.map(key).sort()
  return left.length === right.length && left.every((one, index) => one === right[index])
}

/** The commands as what is saved of them: an id is only what the screen tells them apart by. */
function savedOf(commands: Command[]): string {
  return JSON.stringify(commands.map((one) => [one.policy, one.line, one.cwd, one.env, one.timeout]))
}

/** Whether the owner changed the plan since the screen read it. */
export function isChanged(read: Plan, now: Plan): boolean {
  return JSON.stringify(read.policies) !== JSON.stringify(now.policies)
    || !sameChoices(read.choices, now.choices)
    || savedOf(read.commands) !== savedOf(now.commands)
}
