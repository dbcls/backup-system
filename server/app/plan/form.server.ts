/**
 * The plan that the screen of the policies sends when an owner saves: one
 * field with the plan as JSON, and the revision that the screen read.
 *
 * The shape is checked here, and what the values mean is checked by
 * `problemsOf` and by the save, which both say what is wrong in words that
 * the owner reads.
 */

import { z } from "zod"

import { isStorableText } from "~/api/values"

import type { Plan } from "./model"
import { MAX_CHOICES, MAX_COMMANDS, MAX_POLICIES } from "./names"

/** A text that Postgres stores as it is: a value that it cannot take is refused here, and not found by a failed statement. */
const text = (max: number) => z.string().max(max).refine(isStorableText)

const sent = z.object({
  policies: z.array(z.object({
    id: text(64).min(1),
    name: text(8192),
    everyDays: z.number(),
    keepSnapshots: z.number(),
    destination: text(64).nullable(),
    startMinute: z.number(),
    weekday: z.number().nullable(),
    slot: z.number(),
    maxRemoved: z.number().nullable(),
    lockFile: text(8192),
    credentialsFile: text(8192),
  })).max(MAX_POLICIES * 4),
  choices: z.array(z.object({
    host: text(255),
    path: text(8192),
    policy: text(64).nullable(),
  })).max(MAX_CHOICES * 4),
  commands: z.array(z.object({
    id: text(64),
    policy: text(64).nullable(),
    line: text(16384),
    cwd: text(8192),
    env: text(16384),
    timeout: text(64),
  })).max(MAX_COMMANDS * 4),
})

/** The plan and the revision of a form, or null when the form does not have them in the shape that the screen sends. */
export function parsePlanForm(form: FormData): { plan: Plan, revision: number } | null {
  const json = form.get("plan")
  const typed = form.get("revision")
  // A form without the revision would be read as one from a screen that read no plan.
  if (typeof json !== "string" || typeof typed !== "string" || !/^[0-9]{1,9}$/.test(typed)) return null
  const revision = Number(typed)
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  const parsed = sent.safeParse(value)
  return parsed.success ? { plan: parsed.data, revision } : null
}
