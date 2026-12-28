/**
 * The timer that fetches the prices once a day.
 *
 * It runs inside the process that serves the screens, so a deployment needs
 * nothing beside the Zuke server to keep the prices fresh. Every process has
 * the timer, and the database decides which one fetches (`claim`).
 *
 * The timer looks every ten minutes, and the database says whether a fetch
 * is due: a day after one that succeeded, an hour after one that failed. A
 * look costs two small statements. It does not keep the process alive.
 */

import { priceFetchEnabled } from "~/config.server"
import { getDb } from "~/db/client.server"
import { failureOf } from "~/failure.server"

import { fetchJson, refreshPrices } from "./store.server"

const FIRST_LOOK_MS = 60_000
const LOOK_EVERY_MS = 10 * 60_000

/** The dev server evaluates modules again on every change, so the timers live on `globalThis` and are started once. */
const globalForPrices = globalThis as typeof globalThis & { zukePriceTimers?: true }

async function look(): Promise<void> {
  try {
    await refreshPrices(getDb(), fetchJson)
  } catch (error) {
    // A fetch reports its own failure. This is the database not answering.
    console.error("could not look for the prices to fetch", failureOf(error))
  }
}

/**
 * Starts the timer, once for the process, unless the configuration turns the
 * fetch off. A test run never starts it.
 */
export function startPriceRefresh(env: Record<string, string | undefined> = process.env): void {
  if (globalForPrices.zukePriceTimers === true || !priceFetchEnabled(env)) return
  if (env.NODE_ENV === "test" || env.VITEST !== undefined) return
  globalForPrices.zukePriceTimers = true
  setTimeout(() => void look(), FIRST_LOOK_MS).unref()
  setInterval(() => void look(), LOOK_EVERY_MS).unref()
}
