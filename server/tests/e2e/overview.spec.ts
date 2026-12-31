/**
 * What the runs of the hosts lead to on the screens: the figure of the sizes
 * and the growth, the links, the end of a service, and the copies of the
 * configuration files compared with the plan.
 */

import { randomBytes, randomUUID } from "node:crypto"

import { type Browser, expect, type Page, test } from "@playwright/test"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { createDestination } from "~/destinations/destinations.server"
import { formatDay } from "~/format"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, type Person, removeEverythingOfTheTests, signIn } from "./_people"
import { register, serviceIdOf, type ShownConfig, shownConfig, tab } from "./_screens"

const GIB = 1024 ** 3
const TIB = 1024 ** 4
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const MARK = "保存した設定と違うホストがあります"
const STATUSES = /保存した設定と同じ|保存した設定と違う|保存した設定に無い|未受信/

test.beforeEach(async () => {
  await removeEverythingOfTheTests()
})

test.afterAll(async () => {
  await removeEverythingOfTheTests()
  await closeDatabase()
})

async function signedIn(browser: Browser, person: Person, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext()
  await signIn(context, person, baseURL ?? "")
  return context.newPage()
}

/** Collects what the browser refused or reported, the refusals of the Content Security Policy among them. */
function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text())
  })
  page.on("pageerror", (error) => errors.push(String(error)))
  return errors
}

/** A screen is opened and its script has run: a control does nothing before. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await page.waitForLoadState("networkidle")
}

/** A service of OWNER_A, with the file that a host of it starts with. */
async function ownService(browser: Browser, baseURL: string | undefined, label: string): Promise<{ page: Page, id: string, config: ShownConfig }> {
  const page = await signedIn(browser, OWNER_A, baseURL)
  await register(page, label)
  return { page, id: serviceIdOf(page), config: await shownConfig(page) }
}

async function seedDestination(name: string): Promise<void> {
  await createDestination(getDb(), ADMIN, {
    name,
    label: `${name} の保存先`,
    place: { type: "local", path: "/mnt/e2e" },
    capacityBytes: 1000 * TIB,
    prices: { source: "manual", storageYenPerTibMonth: 1000, restoreYenPerTib: 500 },
    description: "",
  })
}

interface Run {
  /** How long before now the run started. */
  ago: number
  bytes?: number
  host?: string
  destination?: string
  /** The copy of the configuration file. Without it, a file that no plan of these tests makes. */
  config?: unknown
}

/** Sends a run that succeeded, as `zuke run` on a host would. */
async function send(page: Page, config: ShownConfig, run: Run): Promise<void> {
  const started = new Date(Date.now() - run.ago)
  const at = started.toISOString().replace(/\.\d+Z$/, "Z")
  const snapshot = at.replace(/[-:]/g, "")
  const answer = await page.request.put(`/api/v1/runs/${randomUUID()}`, {
    headers: { Authorization: `Bearer ${config.server.token}` },
    data: {
      zuke_version: "0.1.0",
      host: run.host ?? "e2e-host",
      policy: "daily",
      config: run.config ?? { service: config.service, server: { url: config.server.url }, policies: [{ name: "daily", every: "1d", keep_snapshots: 3, destination: { name: run.destination ?? "e2e-storage", type: "local", path: "/mnt/e2e" } }] },
      status: "success",
      started_at: at,
      finished_at: at,
      snapshot,
      after_stopped_run: false,
      changes: { new: 1, changed: 0, removed: 0, unchanged: 10 },
      sent: { files: 1, bytes: 1024 },
      problems: { unreadable: 0, changing: 0, name_too_long: 0, missing_at_destination: 0 },
      history_added: { files: 0, bytes: 0 },
      current: { files: 11, bytes: run.bytes ?? GIB },
      history: { files: 0, bytes: 0 },
      snapshots: { count: 1, oldest: snapshot, newest: snapshot },
    },
  })
  expect(answer.status()).toBe(204)
}

/** The status beside the name of the service, at the top of its screens. */
const heading = (page: Page, label: string) => page.getByRole("heading", { name: label }).locator("..")

async function endService(page: Page, id: string): Promise<void> {
  await open(page, `/services/${id}/settings`)
  await page.getByRole("button", { name: "サービスを終了", exact: true }).click()
  await page.getByRole("dialog", { name: "サービスを終了しますか" }).getByRole("button", { name: "終了", exact: true }).click()
  await expect(page.getByRole("status")).toContainText("サービスを終了しました")
}

test("an owner writes links, changes their order, and the overview shows them; an address that is not HTTP is refused", async ({ browser, baseURL }) => {
  const { page, id } = await ownService(browser, baseURL, "e2e のリンク")
  await open(page, `/services/${id}/settings`)
  const name = (row: number) => page.getByRole("textbox", { name: `名前 (${row} 行目のリンク)` })
  const url = (row: number) => page.getByRole("textbox", { name: `URL (${row} 行目のリンク)` })
  const add = page.getByRole("button", { name: "リンクを追加" })
  // The screen has another button of the same name, for the name of the service.
  const save = page.locator("form").filter({ has: add }).getByRole("button", { name: "保存", exact: true })
  await expect(save).toBeDisabled()

  await add.click()
  await name(1).fill("repository")
  await url(1).fill("https://example.org/repository")
  await add.click()
  await name(2).fill("戻す手順")
  await url(2).fill("http://example.org/restore?a=1&b=2")
  await page.getByRole("button", { name: "上へ (2 行目のリンク)" }).click()
  await expect(name(1)).toHaveValue("戻す手順")
  await save.click()
  await expect(page.getByRole("status")).toContainText("関連リンクを保存しました")
  // Nothing is left to save.
  await expect(save).toBeDisabled()

  const links = page.getByRole("listitem").getByRole("link", { name: /新しいタブで開きます/ })
  const expectStored = async () => {
    await expect(links).toHaveCount(2)
    await expect(links.nth(0)).toContainText("戻す手順")
    await expect(links.nth(0)).toHaveAttribute("href", "http://example.org/restore?a=1&b=2")
    await expect(links.nth(1)).toContainText("repository")
    await expect(links.nth(1)).toHaveAttribute("href", "https://example.org/repository")
    for (const link of await links.all()) await expect(link).toHaveAttribute("target", "_blank")
  }
  await tab(page, "概要").click()
  await expectStored()

  await open(page, `/services/${id}/settings`)
  await add.click()
  await name(3).fill("悪いリンク")
  await url(3).fill("javascript:alert(1)")
  await save.click()
  await expect(page.getByRole("alert")).toContainText("3 行目の URL は、http:// か https:// で始まる URL")
  await expect(url(3)).toHaveAttribute("aria-invalid", "true")
  // What was typed stays in the form, to be corrected.
  await expect(url(3)).toHaveValue("javascript:alert(1)")
  await tab(page, "概要").click()
  await expectStored()
  await expect(page.locator("a[href^='javascript:']")).toHaveCount(0)

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  await admin.goto(`/services/${id}`)
  await expect(admin.getByRole("link", { name: /戻す手順/ })).toHaveAttribute("href", "http://example.org/restore?a=1&b=2")
  await expect(admin.getByRole("link", { name: /repository/ })).toBeVisible()
  await expect(tab(admin, "設定")).toHaveCount(0)
})

test("an owner ends a service and takes the end back, and both are on the record", async ({ browser, baseURL }) => {
  const label = "e2e の終了"
  const { page, id, config } = await ownService(browser, baseURL, label)
  await send(page, config, { ago: HOUR })
  await open(page, `/services/${id}/settings`)
  await expect(heading(page, label)).toContainText("成功")

  await page.getByRole("button", { name: "サービスを終了", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "サービスを終了しますか" })
  await dialog.getByRole("button", { name: "キャンセル" }).click()
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(heading(page, label)).toContainText("成功")
  await expect(page.getByRole("button", { name: "終了を取り消し" })).toHaveCount(0)

  await endService(page, id)
  await expect(heading(page, label)).toContainText("終了")
  await expect(page.getByText(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2} に終了しました。/)).toBeVisible()
  await expect(page.getByText("で実行されています")).toHaveCount(0)
  await page.goto("/")
  await expect(page.getByRole("row").filter({ hasText: label })).toContainText("終了")

  await open(page, `/services/${id}/settings`)
  await page.getByRole("button", { name: "終了を取り消し" }).click()
  await expect(page.getByRole("status")).toContainText("サービスの終了を取り消しました")
  await expect(heading(page, label)).toContainText("成功")
  await expect(page.getByRole("button", { name: "サービスを終了", exact: true })).toBeVisible()

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  await admin.goto("/admins/events")
  for (const operation of ["サービスを終了", "サービスの終了を取り消し"]) {
    const row = admin.getByRole("row").filter({ has: admin.getByRole("cell", { name: operation, exact: true }) }).filter({ hasText: label })
    await expect(row).toContainText("E2E Owner A (e2e-owner-a)")
  }
})

test("a run that arrives after the end is said on the overview, in the settings and at the destination", async ({ browser, baseURL }) => {
  await seedDestination("e2e-late")
  const label = "e2e の終了の後"
  const { page, id, config } = await ownService(browser, baseURL, label)
  await send(page, config, { ago: 2 * HOUR, destination: "e2e-late" })
  await endService(page, id)

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  await admin.goto("/destinations/e2e-late")
  const usage = admin.getByRole("row").filter({ hasText: label })
  await expect(usage).toContainText(`${formatDay(new Date().toISOString())} 終了`)
  await expect(usage).not.toContainText("終了後も実行中")
  await tab(page, "概要").click()
  await expect(page.getByRole("table", { name: "直近の実行" })).toBeVisible()
  await expect(page.getByText("で実行されています")).toHaveCount(0)

  await send(page, config, { ago: HOUR, destination: "e2e-late" })

  await page.reload()
  await expect(page.getByText("終了後も、ホスト e2e-host で実行されています")).toBeVisible()
  await expect(heading(page, label)).toContainText("終了")
  await tab(page, "設定").click()
  await expect(page.getByText("終了後も、ホスト e2e-host で実行されています")).toBeVisible()
  await admin.reload()
  await expect(usage).toContainText("終了後も実行中")
})

test("the overview draws the sizes over the chosen period, and the list says the growth of a day", async ({ browser, baseURL }) => {
  const { page, id, config } = await ownService(browser, baseURL, "e2e の大きさ")
  await open(page, `/services/${id}`)
  await expect(page.getByRole("img", { name: /サイズの推移/ })).toHaveCount(0)
  await expect(page.getByRole("navigation", { name: "図の期間" })).toHaveCount(0)

  await send(page, config, { ago: 40 * DAY, bytes: TIB })
  await send(page, config, { ago: HOUR, bytes: TIB + 31 * GIB })
  await register(page, "e2e の減るサービス")
  const shrinking = await shownConfig(page)
  await send(page, shrinking, { ago: 40 * DAY, bytes: 2 * TIB })
  await send(page, shrinking, { ago: HOUR, bytes: TIB })
  await register(page, "e2e の若いサービス")
  const young = await shownConfig(page)
  await send(page, young, { ago: 3 * DAY, bytes: TIB })
  await send(page, young, { ago: HOUR, bytes: 2 * TIB })

  await page.goto("/")
  const list = page.getByRole("table", { name: "Services" })
  await expect(list.getByRole("columnheader").nth(5)).toHaveText("増加量/日")
  const growth = (label: string) => list.getByRole("row").filter({ hasText: label }).getByRole("cell").nth(5)
  await expect(growth("e2e の大きさ")).toHaveText("+1.00 GiB")
  await expect(growth("e2e の減るサービス")).toHaveText("−33.0 GiB")
  await expect(growth("e2e の若いサービス")).toHaveText("")

  const errors = watchErrors(page)
  await open(page, `/services/${id}`)
  await expect(page.getByRole("img", { name: "サイズの推移 (直近 90 日)" })).toBeVisible()
  await expect(page.getByText("合計 1.03 TiB、直近 31 日で +1.00 GiB/日", { exact: true })).toBeVisible()
  const periods = page.getByRole("navigation", { name: "図の期間" })
  await expect(periods.getByRole("link")).toHaveText(["30 日", "90 日", "1 年"])
  await expect(periods.getByRole("link", { name: "90 日" })).toHaveAttribute("aria-current", "true")

  for (const [period, days] of [["1 年", 365], ["30 日", 30]] as const) {
    await periods.getByRole("link", { name: period }).click()
    await expect(page).toHaveURL(new RegExp(`/services/${id}\\?days=${days}$`))
    await expect(periods.getByRole("link", { name: period })).toHaveAttribute("aria-current", "true")
    await expect(periods.locator("[aria-current]")).toHaveCount(1)
    await expect(page.getByRole("img", { name: `サイズの推移 (直近 ${period})` })).toBeVisible()
  }

  await page.getByText("値を表で見る").click()
  const table = page.getByRole("table", { name: "サイズの推移 (直近 30 日) (表)" })
  // The heading and one row for each day.
  await expect(table.getByRole("row")).toHaveCount(31)
  await expect(table.getByRole("row").nth(1)).toContainText(formatDay(new Date().toISOString()))
  await expect(table.getByRole("row").nth(1)).toContainText("1.03 TiB")
  // A day with no run keeps the size of the run before.
  await expect(table.getByRole("row").nth(30)).toContainText("1.00 TiB")

  // The readout under the pointer is drawn with no inline style too.
  await page.getByRole("img", { name: /サイズの推移/ }).hover()
  await expect(page.locator("[style]")).toHaveCount(0)
  expect(errors).toStrictEqual([])
})

test("a copy that differs from the plan is shown with its lines and a mark, until the host runs the file of the plan", async ({ browser, baseURL }) => {
  await seedDestination("e2e-copy")
  const { page, id, config } = await ownService(browser, baseURL, "e2e の写し")
  async function* scan(): AsyncGenerator<string> {
    const size = { files: 10, size: GIB, changed: { "1d": 1, "7d": 2, "30d": 3 }, small: { files: 0, size: 0 } }
    yield await Promise.resolve(JSON.stringify({ zuke_scan: 1, zuke_version: "0.1.0", host: "e2e-host", root: "/data/e2e", scanned_at: "2026-12-24T03:15:00Z" }))
    yield JSON.stringify({ path: "alpha", ...size })
    yield JSON.stringify({ path: ".", ...size })
  }
  await storeScan(getDb(), id, scan(), randomBytes(32).toString("hex"), scanLimits(10))
  await open(page, `/services/${id}/plan`)
  await page.getByLabel("daily の保存先", { exact: true }).selectOption("e2e-copy")
  const choice = page.getByLabel("/data/e2e/alpha のポリシー", { exact: true })
  const daily = await choice.locator("option", { hasText: /^daily \(/ }).getAttribute("value")
  await choice.selectOption(daily ?? "")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  await page.waitForURL("**/setup")

  const errors = watchErrors(page)
  const copies = page.locator("#copies")
  const host = copies.getByRole("group", { name: "ホスト e2e-host の現在の設定" })
  const lines = copies.getByRole("region", { name: "e2e-host の現在の設定と、保存した設定の違い" })
  const whole = host.getByRole("region", { name: "e2e-host の現在の設定", exact: true })
  const marked = tab(page, `導入 (${MARK})`)
  await expect(host).toContainText("未受信")
  await expect(tab(page, "導入")).toBeVisible()

  await send(page, config, { ago: 2 * HOUR, destination: "e2e-copy" })
  await open(page, `/services/${id}`)
  await expect(marked).toBeVisible()
  await marked.click()
  await expect(host).toContainText("保存した設定と違う")
  // What the mark on the tab is about is above the steps.
  const parts = page.getByRole("heading", { name: /^(ホストの現在の設定|導入の手順)$/ })
  await expect(parts).toHaveText(["ホストの現在の設定", "導入の手順"])
  // The lines that differ come first, and the whole copy is behind them.
  await expect(whole).toBeHidden()
  await host.getByText("zuke.json を表示").click()
  await expect(whole).toContainText("\"keep_snapshots\": 3")
  await expect(lines).toContainText(/- +"keep_snapshots": 3,/)
  await expect(lines).toContainText(/\+ +"keep_snapshots": 30,/)
  await expect(copies).not.toContainText(config.server.token)
  await expect(page.locator("[style]")).toHaveCount(0)

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  await admin.goto(`/services/${id}/setup`)
  const seen = admin.locator("#copies")
  await expect(seen.getByRole("group", { name: "ホスト e2e-host の現在の設定" })).toContainText("保存した設定と違う")
  await expect(seen.getByRole("region", { name: "e2e-host の現在の設定と、保存した設定の違い" })).toContainText(/\+ +"keep_snapshots": 30,/)
  await expect(tab(admin, `導入 (${MARK})`)).toBeVisible()
  expect(await admin.content()).not.toContain(config.server.token)

  // The host puts the file of the screen in place, and its next run sends it without the token.
  const file = JSON.parse(await page.getByRole("region", { name: "e2e-host の zuke.json", exact: true }).innerText()) as { server: { token?: string } }
  expect(file.server.token).toBe(config.server.token)
  delete file.server.token
  await send(page, config, { ago: HOUR, config: file })
  await page.reload()
  await expect(host).toContainText("保存した設定と同じ")
  await expect(lines).toHaveCount(0)
  await expect(whole).toBeHidden()
  await expect(parts).toHaveText(["導入の手順", "ホストの現在の設定"])
  await expect(page.getByText(MARK)).toHaveCount(0)

  await send(page, config, { ago: HOUR, host: "e2e-other" })
  await page.reload()
  // A host that the plan does not have is said to be one, and the tab is not marked for it: its copy never goes away.
  await expect(copies.getByRole("group", { name: "ホスト e2e-other の現在の設定" })).toContainText("保存した設定に無い")
  await expect(host).toContainText("保存した設定と同じ")
  await expect(page.getByText(MARK)).toHaveCount(0)
  expect(errors).toStrictEqual([])
})

test("a service with no plan shows the copy of its host with no comparison and no mark", async ({ browser, baseURL }) => {
  const { page, id, config } = await ownService(browser, baseURL, "e2e の調整が無い")
  await send(page, config, { ago: HOUR })
  await page.goto(`/services/${id}/setup`)

  const copies = page.locator("#copies")
  await expect(copies.getByRole("group", { name: "ホスト e2e-host の現在の設定" })).toBeVisible()
  await copies.getByText("zuke.json を表示").click()
  await expect(copies.getByRole("region", { name: "e2e-host の現在の設定", exact: true })).toContainText("\"keep_snapshots\": 3")
  await expect(copies).not.toContainText(STATUSES)
  await expect(copies).not.toContainText(config.server.token)
  await expect(page.getByText(MARK)).toHaveCount(0)
})
