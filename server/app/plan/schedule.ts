/**
 * The time of day that the Zuke server suggests for a policy
 * (`docs/server.md`, the crontab lines).
 *
 * The day is cut into slots of half an hour. The load of a slot is how many
 * policies of other services are running in it at the same destination. A
 * policy runs from its start for as long as its runs took, and one that does
 * not run every day counts for the part of the days that it runs on.
 *
 * **The suggestion is the quietest slot of the night.** An owner who types a
 * time types a round one, and the hosts of many services would connect to a
 * destination at the same moment.
 *
 * **An owner is told nothing about the other services but a quiet time and
 * whether a time is busy**: not their names, and not how many they are.
 */

export const SLOT_MINUTES = 30

const MINUTES_PER_DAY = 24 * 60

/** The slots of a day. */
export const SLOTS = MINUTES_PER_DAY / SLOT_MINUTES

/** The slots that a suggestion is taken from: midnight to six in the morning. */
const NIGHT_SLOTS = 6 * 60 / SLOT_MINUTES

/** How long a policy with no result yet is taken to run, in minutes. */
export const UNKNOWN_RUN_MINUTES = 30

/** How much more than the quietest slot of the night a slot has to carry to be called busy: one policy that runs every day. */
const BUSY_OVER_QUIETEST = 1

/** The parts that a load is rounded to: the sum of the fractions of several policies is not exact. */
const LOAD_STEPS = 1e12

/** A policy of another service, as far as the load needs it. */
export interface Running {
  startMinute: number
  /** How long its runs took, in minutes. */
  minutes: number
  everyDays: number
}

export function slotOf(minute: number): number {
  return Math.floor(minute / SLOT_MINUTES) % SLOTS
}

/** The load of every slot of the day. */
export function slotLoads(running: Running[]): number[] {
  const loads = new Array<number>(SLOTS).fill(0)
  for (const one of running) {
    const first = slotOf(one.startMinute)
    // A run that takes longer than a day is in every slot once.
    const minutes = Math.min(Math.max(Math.ceil(one.minutes), 1), MINUTES_PER_DAY)
    const last = Math.floor((one.startMinute + minutes - 1) / SLOT_MINUTES)
    const count = Math.min(SLOTS, last - Math.floor(one.startMinute / SLOT_MINUTES) + 1)
    for (let step = 0; step < count; step++) {
      const slot = (first + step) % SLOTS
      loads[slot] = (loads[slot] ?? 0) + 1 / Math.max(1, one.everyDays)
    }
  }
  // Seven policies that each run every seventh day are one, and not a little less than one.
  return loads.map((load) => Math.round(load * LOAD_STEPS) / LOAD_STEPS)
}

/** What an owner is shown of the loads of one destination. */
export interface Quiet {
  /** The slots of the night, the quietest first. */
  quietSlots: number[]
  /** The slots of the day that carry much more than the quietest slot of the night. */
  busySlots: number[]
}

/** The quiet and the busy times of the destinations, as the owners of one service are shown them. */
export interface QuietTimes {
  /** By the name of the destination, for the destinations that a policy of another service copies to. */
  byDestination: Record<string, Quiet>
  /** For a destination that no policy of another service copies to. */
  free: Quiet
}

/** What is shown of the destination with the name, or of no destination yet. */
export function quietFor(times: QuietTimes, destination: string | null): Quiet {
  return destination === null ? times.free : times.byDestination[destination] ?? times.free
}

/**
 * `turn` decides which of the slots that are equally quiet comes first. It is
 * a number of the service, so that two services that are set up while the
 * night is empty do not get the same time.
 */
export function quietOf(loads: number[], turn = 0): Quiet {
  const night = loads.slice(0, NIGHT_SLOTS).map((load, slot) => ({ load, slot }))
  const quietest = Math.min(...night.map((one) => one.load))
  const place = (slot: number): number => (slot - (turn % NIGHT_SLOTS) + NIGHT_SLOTS) % NIGHT_SLOTS
  return {
    quietSlots: [...night].sort((a, b) => a.load - b.load || place(a.slot) - place(b.slot)).map((one) => one.slot),
    busySlots: loads.flatMap((load, slot) => load - quietest >= BUSY_OVER_QUIETEST ? [slot] : []),
  }
}

/** What is shown for a destination that nothing copies to. */
export function nobody(turn = 0): Quiet {
  return quietOf(new Array<number>(SLOTS).fill(0), turn)
}

/** The minutes within a slot that a suggestion starts at, so that the policies of one slot do not all start on the half hour. */
const OFFSETS = [0, 10, 20]

/**
 * The time that is suggested for a policy: the quietest slot of the night
 * that the other policies of the same plan do not start in, so that the
 * policies of one service are apart too.
 *
 * `number` is the place of the policy among the policies of its plan. It
 * picks the minute within the slot.
 */
export function suggestedMinute(quiet: Quiet, takenMinutes: number[], number: number): number {
  const taken = new Set(takenMinutes.map(slotOf))
  const free = quiet.quietSlots.filter((slot) => !taken.has(slot))
  const slots = free.length > 0 ? free : quiet.quietSlots
  const slot = slots[0] ?? 0
  return slot * SLOT_MINUTES + (OFFSETS[number % OFFSETS.length] ?? 0)
}

export function isBusy(quiet: Quiet, minute: number): boolean {
  return quiet.busySlots.includes(slotOf(minute))
}
