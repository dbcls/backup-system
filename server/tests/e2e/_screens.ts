/**
 * What several end-to-end tests do on the screens of a service.
 */

import { expect, type Page } from "@playwright/test"

/** The id of the service whose screen is open. */
export function serviceIdOf(page: Page): string {
  return /^\/services\/([0-9a-f-]{36})/.exec(new URL(page.url()).pathname)?.[1] ?? ""
}

export interface ShownConfig {
  service: { id: string, label: string }
  server: { url: string, token: string }
}

/** The configuration file that the screen of the steps shows. */
export async function shownConfig(page: Page): Promise<ShownConfig> {
  return JSON.parse(await page.getByTestId("first-config").innerText()) as ShownConfig
}

/** A tab of the screens of a service. A screen can have another link to the same screen in its text. */
export function tab(page: Page, name: string) {
  return page.getByRole("navigation", { name: /の画面$/ }).getByRole("link", { name, exact: true })
}

/** Opens the dialog of the list in which a service is registered. */
export async function openRegistration(page: Page) {
  await page.getByRole("button", { name: "サービスを登録", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "サービスを登録" })
  await expect(dialog).toBeVisible()
  return dialog
}

/** Registers a service that is backed up, and stays on the steps that put zuke on a host. */
export async function register(page: Page, label: string): Promise<void> {
  await page.goto("/")
  // The script of the screen has to run before the button opens the dialog.
  await page.waitForLoadState("networkidle")
  const dialog = await openRegistration(page)
  await dialog.getByLabel("サービス名").fill(label)
  await dialog.getByRole("button", { name: "登録", exact: true }).click()
  await page.waitForURL("**/setup")
}

/**
 * Sends a run that succeeded, as `zuke run` on a host would, for a policy
 * that copies to the named destination.
 */
export async function sendRun(page: Page, config: ShownConfig, run: { id: string, destination: string, currentBytes: number, historyBytes: number, startedAt?: string, finishedAt?: string }): Promise<void> {
  const answer = await page.request.put(`/api/v1/runs/${run.id}`, {
    headers: { Authorization: `Bearer ${config.server.token}` },
    data: {
      zuke_version: "0.1.0",
      host: "e2e-host",
      policy: "daily",
      config: { service: config.service, server: { url: config.server.url }, policies: [{ name: "daily", every: "1d", keep_snapshots: 30, destination: { name: run.destination, type: "local", path: "/mnt/e2e" } }] },
      status: "success",
      started_at: run.startedAt ?? "2026-12-23T19:00:00Z",
      finished_at: run.finishedAt ?? "2026-12-23T19:36:00Z",
      snapshot: "20261223T190000Z",
      after_stopped_run: false,
      changes: { new: 1, changed: 0, removed: 0, unchanged: 10 },
      sent: { files: 1, bytes: 1024 },
      problems: { unreadable: 0, changing: 0, name_too_long: 0, missing_at_destination: 0 },
      history_added: { files: 0, bytes: 0 },
      current: { files: 11, bytes: run.currentBytes },
      history: { files: 0, bytes: run.historyBytes },
      snapshots: { count: 1, oldest: "20261223T190000Z", newest: "20261223T190000Z" },
    },
  })
  expect(answer.status()).toBe(204)
}
