/**
 * The plan as the screen holds it while an owner changes it. Nothing here is
 * saved until the owner saves.
 */

import type { Choice, Plan, Policy } from "../model"
import { freeName, MAX_POLICIES, WEEKLY } from "../names"
import type { Quiet } from "../schedule"
import { suggestedMinute } from "../schedule"

/** What an owner chooses for a directory: a policy by its id, null for not copying it, or undefined for following the directory above. */
export type Chosen = string | null | undefined

export type DraftAction =
  | { type: "choose", host: string, path: string, chosen: Chosen }
  | { type: "change-policy", id: string, change: Partial<Omit<Policy, "id" | "slot" | "weekday">> & { weekday?: number } }
  | { type: "add-policy", policy: Policy }
  | { type: "remove-policy", id: string }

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
      }
  }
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
  }
}

function sameChoices(a: Choice[], b: Choice[]): boolean {
  const key = (one: Choice) => JSON.stringify([one.host, one.path, one.policy])
  const left = a.map(key).sort()
  const right = b.map(key).sort()
  return left.length === right.length && left.every((one, index) => one === right[index])
}

/** Whether the owner changed the plan since the screen read it. */
export function isChanged(read: Plan, now: Plan): boolean {
  return JSON.stringify(read.policies) !== JSON.stringify(now.policies) || !sameChoices(read.choices, now.choices)
}
