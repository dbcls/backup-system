import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { isBusy, nobody, quietOf, type Running, slotLoads, slotOf, SLOTS, suggestedMinute, UNKNOWN_RUN_MINUTES } from "./schedule"

const running: fc.Arbitrary<Running> = fc.record({
  startMinute: fc.integer({ min: 0, max: 1439 }),
  minutes: fc.integer({ min: 0, max: 5000 }),
  everyDays: fc.integer({ min: 1, max: 31 }),
})

/** The slots that a run touches, found minute by minute. */
function touched(one: Running): Set<number> {
  const slots = new Set<number>()
  for (let step = 0; step < Math.min(Math.max(one.minutes, 1), 1440); step++) slots.add(Math.floor(((one.startMinute + step) % 1440) / 30))
  return slots
}

const sum = (all: number[]): number => all.reduce((a, b) => a + b, 0)

const daily = (startMinute: number, minutes = 30): Running => ({ startMinute, minutes, everyDays: 1 })

describe("slotLoads", () => {
  it("has 48 slots that are empty with nothing running", () => {
    expect(slotLoads([])).toStrictEqual(new Array<number>(48).fill(0))
  })

  it("puts each run into the slots that it touches, divided by its interval", () => {
    fc.assert(fc.property(fc.array(running, { maxLength: 8 }), (all) => {
      const loads = slotLoads(all)
      const slots = all.map(touched)

      expect(loads).toHaveLength(SLOTS)
      expect(sum(loads)).toBeCloseTo(sum(all.map((one, i) => (slots[i]?.size ?? 0) / one.everyDays)), 8)
      for (const [slot, load] of loads.entries()) {
        expect(load).toBeCloseTo(sum(all.map((one, i) => slots[i]?.has(slot) === true ? 1 / one.everyDays : 0)), 8)
      }
    }))
  })

  it("wraps a run over midnight", () => {
    const loads = slotLoads([daily(1430, 30)])

    expect([loads[47], loads[0], sum(loads)]).toStrictEqual([1, 1, 2])
  })

  it.each([1440, 1441, 100_000])("counts a run of %d minutes once in every slot", (minutes) => {
    expect(slotLoads([daily(10, minutes)])).toStrictEqual(new Array<number>(48).fill(1))
  })
})

describe("quietOf", () => {
  const loads = fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 48, maxLength: 48 })

  it("orders the 12 slots of the night by their load, and by the turn when equal", () => {
    fc.assert(fc.property(loads, fc.nat(1000), (all, turn) => {
      const { quietSlots, busySlots } = quietOf(all, turn)
      const place = (slot: number): number => (slot - (turn % 12) + 12) % 12

      expect([...quietSlots].sort((a, b) => a - b)).toStrictEqual([...Array(12).keys()])
      expect(quietSlots).toStrictEqual([...Array(12).keys()].sort((a, b) => (all[a] ?? 0) - (all[b] ?? 0) || place(a) - place(b)))
      const least = Math.min(...all.slice(0, 12))
      expect(busySlots).toStrictEqual([...Array(48).keys()].filter((slot) => (all[slot] ?? 0) >= least + 1))
    }))
  })

  it("starts an empty night at the slot of the turn", () => {
    expect([nobody(0).quietSlots[0], nobody(5).quietSlots[0], nobody(17).quietSlots[0]]).toStrictEqual([0, 5, 5])
  })

  it("calls a slot busy that carries one daily policy more than the quietest", () => {
    expect(quietOf(slotLoads([daily(720)])).busySlots).toStrictEqual([24])
  })

  it("calls a slot busy where 7 weekly policies run, which is one run a day", () => {
    const weekly = Array.from({ length: 7 }, () => ({ startMinute: 720, minutes: 30, everyDays: 7 }))

    expect(quietOf(slotLoads(weekly)).busySlots).toStrictEqual([24])
  })

  it("takes slots with the same load as equally quiet, whatever the order the policies were added in", () => {
    const at = (startMinute: number, everyDays: number): Running => ({ startMinute, minutes: 30, everyDays })
    // Both slots carry 1/3 + 1/5 + 1/7.
    const loads = slotLoads([at(0, 3), at(0, 5), at(0, 7), at(30, 7), at(30, 5), at(30, 3)])
    const others = Array.from({ length: 10 }, (_, i) => daily(60 + i * 30))
    const all = loads.map((load, slot) => load + (slotLoads(others)[slot] ?? 0))

    expect(quietOf(all, 0).quietSlots.slice(0, 2)).toStrictEqual([0, 1])
  })
})

describe("quietOf of equal loads", () => {
  it("orders one daily policy and 7 weekly policies by the turn, as they are the same load", () => {
    const weekly = Array.from({ length: 7 }, () => ({ startMinute: 30, minutes: 30, everyDays: 7 }))
    // The rest of the night carries two daily policies.
    const rest = Array.from({ length: 10 }, (_, i) => [daily(60 + i * 30), daily(60 + i * 30)]).flat()

    expect(quietOf(slotLoads([daily(0), ...weekly, ...rest]), 0).quietSlots.slice(0, 2)).toStrictEqual([0, 1])
  })
})

describe("suggestedMinute and isBusy", () => {
  const quiet = fc.tuple(fc.array(running, { maxLength: 20 }), fc.nat(100)).map(([all, turn]) => quietOf(slotLoads(all), turn))
  const minutes = fc.array(fc.integer({ min: 0, max: 1439 }), { maxLength: 12 })

  it("suggests a time of the night that the plan has not taken, while one is free", () => {
    fc.assert(fc.property(quiet, minutes, fc.nat(20), (q, taken, number) => {
      const minute = suggestedMinute(q, taken, number)
      const used = new Set(taken.map(slotOf))
      const free = q.quietSlots.filter((slot) => !used.has(slot))

      expect(minute).toBeGreaterThanOrEqual(0)
      expect(minute).toBeLessThan(360)
      expect(Number.isInteger(minute)).toBe(true)
      expect(slotOf(minute)).toBe(free[0] ?? q.quietSlots[0])
    }))
  })

  it("still suggests a time when the plan has taken the whole night", () => {
    const night = Array.from({ length: 12 }, (_, i) => i * 30)

    expect(suggestedMinute(nobody(), night, 1)).toBe(10)
  })

  it("says that a time is busy when its slot is", () => {
    const q = quietOf(slotLoads([daily(720)]))

    expect([719, 720, 749, 750].map((minute) => isBusy(q, minute))).toStrictEqual([false, true, true, false])
  })

  it("takes a run with no result to be half an hour", () => {
    expect(UNKNOWN_RUN_MINUTES).toBe(30)
  })
})
