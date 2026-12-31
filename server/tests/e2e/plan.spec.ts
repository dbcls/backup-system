/**
 * The screen of the policies, and the form of step 3 of the setup screen that
 * sends a scan result file.
 */

import { randomBytes, randomUUID } from "node:crypto"
import { gzipSync } from "node:zlib"

import { type Browser, expect, type Locator, type Page, test } from "@playwright/test"

import { scanLimits, storeScan } from "~/api/scans.server"
import { getDb } from "~/db/client.server"
import { createDestination, setDestinationClosed } from "~/destinations/destinations.server"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, OWNER_B, type Person, removeEverythingOfTheTests, signIn } from "./_people"
import { register, sendRun, serviceIdOf, shownConfig, tab } from "./_screens"

const GIB = 1024 ** 3
const TIB = 1024 ** 4

test.beforeEach(async () => {
  await removeEverythingOfTheTests()
})

test.afterAll(async () => {
  await removeEverythingOfTheTests()
  await closeDatabase()
})

interface Directory {
  path: string
  size: number
  files?: number
  unreadable?: number
}

/** The lines of a scan result. `directories` are listed each after the ones under it, without `.`. */
function scanLines(host: string, root: string, directories: Directory[], rootSize: number, scannedAt = "2026-12-24T03:15:00Z"): string[] {
  const line = (one: Directory) => JSON.stringify({
    path: one.path,
    files: one.files ?? 10,
    size: one.size,
    changed: { "1d": Math.floor(one.size / 100), "7d": Math.floor(one.size / 20), "30d": Math.floor(one.size / 10) },
    small: { files: 0, size: 0 },
    ...(one.unreadable === undefined ? {} : { unreadable: one.unreadable }),
  })
  return [
    JSON.stringify({ zuke_scan: 1, zuke_version: "0.1.0", host, root, scanned_at: scannedAt }),
    ...directories.map(line),
    line({ path: ".", size: rootSize }),
  ]
}

async function seedScan(serviceId: string, lines: string[]): Promise<void> {
  async function* each(): AsyncGenerator<string> {
    for (const line of lines) yield await Promise.resolve(line)
  }
  await storeScan(getDb(), serviceId, each(), randomBytes(32).toString("hex"), scanLimits(10_000))
}

/** alpha/inner/deep (4 TiB in alpha), beta, Zeta, and big with 120 directories of 1 GiB. */
function tree(host = "e2e-host", root = "/data/e2e"): string[] {
  const many: Directory[] = Array.from({ length: 120 }, (_, n) => ({ path: `big/d${String(n).padStart(3, "0")}`, size: GIB }))
  return scanLines(host, root, [
    { path: "alpha/inner/deep", size: TIB },
    { path: "alpha/inner", size: 3 * TIB },
    { path: "alpha", size: 4 * TIB },
    { path: "beta", size: TIB, unreadable: 2 },
    { path: "Zeta", size: TIB },
    ...many,
    { path: "big", size: 120 * GIB },
  ], 6 * TIB + 120 * GIB)
}

async function seedDestination(name: string, label: string): Promise<void> {
  await createDestination(getDb(), ADMIN, {
    name,
    label,
    place: { type: "local", path: "/mnt/e2e" },
    capacityBytes: 1000 * TIB,
    prices: { source: "manual", storageYenPerTibMonth: 1000, restoreYenPerTib: 500 },
    description: "",
  })
}

async function seedDestinations(): Promise<void> {
  await seedDestination("e2e-one", "e2e の保存先 1")
  await seedDestination("e2e-two", "e2e の保存先 2")
}

async function signedIn(browser: Browser, person: Person, baseURL: string | undefined): Promise<Page> {
  const context = await browser.newContext()
  await signIn(context, person, baseURL ?? "")
  return context.newPage()
}

/** A service of OWNER_A with the scan results, on the screen of the policies. */
async function planPage(browser: Browser, baseURL: string | undefined, ...scans: string[][]): Promise<{ page: Page, id: string }> {
  const page = await signedIn(browser, OWNER_A, baseURL)
  await register(page, "e2e の調整")
  const id = serviceIdOf(page)
  for (const lines of scans) await seedScan(id, lines)
  await openPlan(page, id)
  return { page, id }
}

async function openPlan(page: Page, id: string): Promise<void> {
  await page.goto(`/services/${id}/plan`)
  // The script of the screen has to run before a control does anything.
  await page.waitForLoadState("networkidle")
}

const choice = (page: Page, path: string): Locator => page.getByLabel(`${path} のポリシー`, { exact: true })
const field = (page: Page, label: string): Locator => page.getByLabel(label, { exact: true })
/** The names of the policies, in the order of the rows. Each is labelled with the number of its row. */
const policyNames = (page: Page): Locator => page.getByLabel(/^ポリシー名 \(\d+ 行目\)$/)
const saveButton = (page: Page): Locator => page.getByRole("button", { name: "保存", exact: true })
const opener = (page: Page, path: string): Locator => page.getByRole("button", { name: `${path} を開く`, exact: true })
const closer = (page: Page, path: string): Locator => page.getByRole("button", { name: `${path} を閉じる`, exact: true })

/** Chooses the option of a directory by the name of the policy, whatever follows the name in the option. */
async function choose(page: Page, path: string, policy: string): Promise<void> {
  const value = await choice(page, path).locator("option", { hasText: new RegExp(`^${policy} \\(`) }).getAttribute("value")
  await choice(page, path).selectOption(value ?? "")
}

/** The paths of the choices of a tree, in the order of the screen. */
async function shownPaths(page: Page, host = "e2e-host", root = "/data/e2e"): Promise<string[]> {
  const boxes = page.getByRole("list", { name: `${host} の ${root} の directory` }).locator("select")
  return boxes.evaluateAll((all) => all.map((one) => (one.getAttribute("aria-label") ?? "").replace(/ のポリシー$/, "")))
}

function estimateOf(page: Page, label: string): Locator {
  return page.getByRole("region", { name: `${label} の見積もり`, exact: true })
}

async function monthlyYen(section: Locator): Promise<number> {
  const text = await section.locator("dt").filter({ hasText: /^月額$/ }).locator("xpath=following-sibling::dd").innerText()
  return Number(text.replace(/[,円\s]/g, ""))
}

async function save(page: Page, id: string): Promise<void> {
  await saveButton(page).click()
  await page.waitForURL(`**/services/${id}/setup`)
}

test("a service with no scan result says so and links to the steps of the scan, with no tree and no save button", async ({ browser, baseURL }) => {
  const { page, id } = await planPage(browser, baseURL)

  await expect(page.getByText("まだありません。ホストで scan を実行してください。")).toBeVisible()
  await expect(page.getByRole("link", { name: "scan の手順へ進む" })).toHaveAttribute("href", `/services/${id}/setup#scan`)
  await expect(saveButton(page)).toHaveCount(0)
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "ポリシーを追加" })).toHaveCount(0)
})

test("the tree is in name order, opens a directory at a time, pages by 100 and does not read a branch twice", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  const asked: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/plan/directories")) asked.push(request.url())
  })

  expect(await shownPaths(page)).toStrictEqual(["/data/e2e", "/data/e2e/Zeta", "/data/e2e/alpha", "/data/e2e/beta", "/data/e2e/big"])
  await expect(page.getByText("読み取り不可 2 個")).toBeVisible()

  await opener(page, "/data/e2e/alpha").click()
  await expect(choice(page, "/data/e2e/alpha/inner")).toBeVisible()
  await opener(page, "/data/e2e/alpha/inner").click()
  await expect(choice(page, "/data/e2e/alpha/inner/deep")).toBeVisible()
  await expect(opener(page, "/data/e2e/alpha/inner/deep")).toHaveCount(0)

  await opener(page, "/data/e2e/big").click()
  await expect(choice(page, "/data/e2e/big/d000")).toBeVisible()
  const under = page.locator("select[aria-label^='/data/e2e/big/']")
  await expect(under).toHaveCount(100)
  await expect(page.getByText("100 / 120 個を表示中。残り 20 個の合計は 20.0 GiB")).toBeVisible()
  await page.getByRole("button", { name: "次の 100 個を表示" }).click()
  await expect(under).toHaveCount(120)
  await expect(page.getByRole("button", { name: "次の 100 個を表示" })).toHaveCount(0)
  await expect(page.getByText("個を表示中")).toHaveCount(0)

  const before = asked.length
  expect(before).toBe(4)
  await closer(page, "/data/e2e/big").click()
  await expect(under).toHaveCount(0)
  await opener(page, "/data/e2e/big").click()
  await expect(under).toHaveCount(120)
  // Closing a parent and opening it again keeps what was open under it.
  await closer(page, "/data/e2e/alpha").click()
  await opener(page, "/data/e2e/alpha").click()
  await expect(choice(page, "/data/e2e/alpha/inner/deep")).toHaveCount(1)
  expect(asked.length).toBe(before)
  const paths = await shownPaths(page)
  expect(new Set(paths).size).toBe(paths.length)
})

test("a saved choice on the second page of a directory is shown when the screen opens, and once after the rest is read", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await opener(page, "/data/e2e/big").click()
  await page.getByRole("button", { name: "次の 100 個を表示" }).click()
  await choose(page, "/data/e2e/big/d110", "daily")
  await save(page, id)

  await openPlan(page, id)
  const under = page.locator("select[aria-label^='/data/e2e/big/']")
  await expect(under).toHaveCount(101)
  await expect(choice(page, "/data/e2e/big/d110").locator("option:checked")).toContainText("daily")
  await expect(page.getByText("残り 19 個の合計は 19.0 GiB")).toBeVisible()
  await page.getByRole("button", { name: "次の 100 個を表示" }).click()
  await expect(under).toHaveCount(120)
})

test("a new plan has daily, weekly and monthly at different times and no destination chosen", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())

  const names = policyNames(page)
  await expect(names).toHaveCount(3)
  for (const [index, [name, every, keep]] of [["daily", "1", "30"], ["weekly", "7", "8"], ["monthly", "31", "12"]].entries()) {
    await expect(names.nth(index)).toHaveValue(name ?? "")
    await expect(field(page, `${name} の頻度 (日数)`)).toHaveValue(every ?? "")
    await expect(field(page, `${name} の保持数`)).toHaveValue(keep ?? "")
    await expect(field(page, `${name} の保存先`)).toHaveValue("")
  }
  const times = await Promise.all(["daily", "weekly", "monthly"].map((name) => field(page, `${name} の開始時刻`).inputValue()))
  expect(new Set(times).size, times.join()).toBe(3)
  await expect(field(page, "weekly の曜日")).toBeVisible()
  await expect(field(page, "daily の曜日")).toHaveCount(0)
  await expect(page.getByText("未保存の変更あり")).toHaveCount(0)
})

test("choosing a policy for a directory is followed below it and changes the estimate at once", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())
  await opener(page, "/data/e2e/alpha").click()
  await opener(page, "/data/e2e/alpha/inner").click()

  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await expect(choice(page, "/data/e2e/alpha/inner").locator("option:checked")).toHaveText("親と同じ (daily)")
  await expect(choice(page, "/data/e2e/alpha/inner/deep").locator("option:checked")).toHaveText("親と同じ (daily)")
  await expect(choice(page, "/data/e2e/beta").locator("option:checked")).toHaveText("親と同じ (コピーしない)")
  await expect(page.getByText("未保存の変更あり")).toBeVisible()

  const section = estimateOf(page, "e2e の保存先 1")
  const all = await monthlyYen(section)
  // At least the latest copy of 4 TiB at 1,000 yen.
  expect(all).toBeGreaterThanOrEqual(4000)

  await choice(page, "/data/e2e/alpha/inner").selectOption("none")
  await expect(choice(page, "/data/e2e/alpha/inner/deep").locator("option:checked")).toHaveText("親と同じ (コピーしない)")
  const less = await monthlyYen(section)
  expect(less).toBeLessThan(all)
  expect(less).toBeGreaterThanOrEqual(1000)

  // Going back to following the directory above gives the estimate from before.
  await choice(page, "/data/e2e/alpha/inner").selectOption("")
  expect(await monthlyYen(section)).toBe(all)
})

test("a plan that cannot be saved disables the button and says each reason once", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())
  await expect(saveButton(page)).toBeEnabled()

  await policyNames(page).nth(1).fill("daily")
  await expect(saveButton(page)).toBeDisabled()
  await expect(page.getByText("ポリシー名 daily が重複しています")).toHaveCount(1)
  await policyNames(page).nth(1).fill("weekly")
  await expect(saveButton(page)).toBeEnabled()

  await choose(page, "/data/e2e/alpha", "daily")
  await expect(saveButton(page)).toBeDisabled()
  await expect(page.getByText("daily: 保存先を選んでください。")).toHaveCount(1)
  await field(page, "daily の保存先").selectOption("e2e-one")
  await expect(saveButton(page)).toBeEnabled()

  for (const wrong of ["0", "32"]) {
    await field(page, "monthly の頻度 (日数)").fill(wrong)
    await expect(saveButton(page)).toBeDisabled()
    await expect(page.getByText("monthly: 頻度は、1 日から 31 日までの日数で入力してください。")).toHaveCount(1)
    await field(page, "monthly の頻度 (日数)").fill("31")
    await expect(saveButton(page)).toBeEnabled()
  }
})

test("a saved plan goes to the setup screen and comes back with the same values and who saved", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "weekly の保存先").selectOption("e2e-two")
  await field(page, "daily の開始時刻").fill("03:40")
  await field(page, "daily の保持数").fill("14")
  await field(page, "weekly の曜日").selectOption({ label: "水曜" })
  await choose(page, "/data/e2e/alpha", "daily")
  await choose(page, "/data/e2e/beta", "weekly")
  await opener(page, "/data/e2e/alpha").click()
  await choice(page, "/data/e2e/alpha/inner").selectOption("none")
  await save(page, id)

  await openPlan(page, id)
  await expect(field(page, "daily の保存先")).toHaveValue("e2e-one")
  await expect(field(page, "weekly の保存先")).toHaveValue("e2e-two")
  await expect(field(page, "monthly の保存先")).toHaveValue("")
  await expect(field(page, "daily の開始時刻")).toHaveValue("03:40")
  await expect(field(page, "daily の保持数")).toHaveValue("14")
  await expect(field(page, "weekly の曜日")).toHaveValue("3")
  await expect(choice(page, "/data/e2e/alpha").locator("option:checked")).toContainText("daily")
  await expect(choice(page, "/data/e2e/beta").locator("option:checked")).toContainText("weekly")
  // The screen opens down to the choices.
  await expect(choice(page, "/data/e2e/alpha/inner").locator("option:checked")).toHaveText("コピーしない")
  await expect(page.getByText("最後の保存:")).toContainText("e2e-owner-a")
  await expect(page.getByText("未保存の変更あり")).toHaveCount(0)
})

test("a save from a screen opened before another owner saved is refused, also the second time", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page: a, id } = await planPage(browser, baseURL, tree())
  await tab(a, "設定").click()
  await a.getByLabel("追加する DDBJ account").fill(OWNER_B.accountName)
  await a.getByRole("button", { name: "担当者を追加" }).click()
  await expect(a.getByRole("status")).toContainText("担当者に追加しました")
  const b = await signedIn(browser, OWNER_B, baseURL)
  await b.goto("/")
  await openPlan(b, id)
  await openPlan(a, id)

  await field(a, "daily の保持数").fill("11")
  await save(a, id)

  await field(b, "daily の保持数").fill("22")
  await saveButton(b).click()
  await expect(b.getByRole("alert")).toContainText("別の担当者が先に保存しました。")
  expect(new URL(b.url()).pathname).toBe(`/services/${id}/plan`)
  // What B typed is still there, and pressing again does not write over what A saved.
  await expect(field(b, "daily の保持数")).toHaveValue("22")
  await saveButton(b).click()
  await expect(b.getByRole("alert")).toContainText("別の担当者が先に保存しました。")
  expect(new URL(b.url()).pathname).toBe(`/services/${id}/plan`)

  await openPlan(a, id)
  await expect(field(a, "daily の保持数")).toHaveValue("11")
})

test("a closed destination is offered only to the policy that was saved with it, marked", async ({ browser, baseURL }) => {
  await seedDestinations()
  await seedDestination("e2e-three", "e2e の保存先 3")
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await save(page, id)
  await setDestinationClosed(getDb(), ADMIN, "e2e-one", true)

  await openPlan(page, id)
  await expect(field(page, "daily の保存先")).toHaveValue("e2e-one")
  await expect(field(page, "daily の保存先").locator("option:checked")).toHaveText("e2e の保存先 1 (新規選択停止中)")
  await expect(field(page, "weekly の保存先").locator("option[value='e2e-one']")).toHaveCount(0)
  await page.getByRole("button", { name: "ポリシーを追加" }).click()
  await expect(field(page, "policy の保存先")).toBeVisible()
  await expect(field(page, "policy の保存先").locator("option[value='e2e-one']")).toHaveCount(0)
  // The policy keeps it, and the plan with it can still be saved.
  await field(page, "daily の保持数").fill("31")
  await save(page, id)
})

async function removeScan(page: Page, host: string, root: string): Promise<void> {
  await page.getByRole("table", { name: "scan 結果" }).getByRole("row").filter({ hasText: root }).getByRole("button", { name: "削除", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "scan 結果を削除しますか" })
  await expect(dialog).toContainText(`${host}:${root} の scan 結果を削除します。`)
  await dialog.getByRole("button", { name: "削除", exact: true }).click()
  await expect(page.getByRole("status")).toContainText("scan 結果を削除しました。")
}

test("removing the scan result of a saved plan lists its choices as unknown directories and keeps unsaved changes", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await choose(page, "/data/e2e/beta", "daily")
  await save(page, id)
  await openPlan(page, id)
  await field(page, "daily の保持数").fill("9")

  await removeScan(page, "e2e-host", "/data/e2e")
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "scan 結果に無い directory" })).toBeVisible()
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  await expect(choice(page, "/data/e2e/beta")).toBeVisible()
  await expect(field(page, "daily の保持数")).toHaveValue("9")
  await expect(page.getByText("未保存の変更あり")).toBeVisible()

  const row = page.getByRole("listitem").filter({ has: choice(page, "/data/e2e/beta") })
  await row.getByRole("button", { name: "選択を解除" }).click()
  await expect(choice(page, "/data/e2e/beta")).toHaveCount(0)
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  // The choice of a directory that no result has any more is kept by a save.
  await save(page, id)
  await openPlan(page, id)
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  await expect(choice(page, "/data/e2e/beta")).toHaveCount(0)
})

test("removing the only scan result before the first save keeps the policies and the choices on the screen", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "daily の保持数").fill("9")
  await choose(page, "/data/e2e/alpha", "daily")

  await removeScan(page, "e2e-host", "/data/e2e")
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "scan 結果に無い directory" })).toBeVisible()
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  await expect(field(page, "daily の保持数")).toHaveValue("9")
})

test("only an owner reaches the screen, the directories and the form of the scan file", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  const { page: owner, id } = await planPage(browser, baseURL, tree())
  await register(owner, "e2e の別のサービス")
  const otherId = serviceIdOf(owner)
  await seedScan(otherId, tree("e2e-other", "/data/other"))
  await openPlan(owner, id)

  const directories = async (page: Page, service: string, query: string) => page.request.get(`/services/${service}/plan/directories?${query}`, { maxRedirects: 0 })
  // As the script of the screen sends it, so that the check against other sites is not what refuses.
  const send = async (page: Page, service: string) => page.request.post(`/services/${service}/scans`, {
    headers: { "Origin": address, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/gzip" },
    data: gzipSync(`${tree("e2e-sent", "/data/sent").join("\n")}\n`),
    maxRedirects: 0,
  })
  const scanIdOf = async (service: string) => {
    await openPlan(owner, service)
    const asked = owner.waitForRequest((request) => request.url().includes("/plan/directories"))
    await owner.locator("ul[aria-label$=' の directory']").getByRole("button", { name: /\/big を開く$/ }).click()
    return new URL((await asked).url()).searchParams.get("scan") ?? ""
  }
  const scanId = await scanIdOf(id)
  const otherScanId = await scanIdOf(otherId)
  const query = `scan=${scanId}&under=big&offset=0`
  expect((await directories(owner, id, query)).status()).toBe(200)
  // The id of a scan of another service gives nothing through this service.
  expect((await directories(owner, id, `scan=${otherScanId}&under=big&offset=0`)).status()).toBe(404)

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  expect((await admin.goto(`/services/${id}/plan`))?.status()).toBe(403)
  await expect(admin.locator("select")).toHaveCount(0)
  expect((await directories(admin, id, query)).status()).toBe(403)
  expect((await send(admin, id)).status()).toBe(403)

  const other = await signedIn(browser, OWNER_B, baseURL)
  const nothing = randomUUID()
  for (const service of [id, nothing]) {
    expect((await other.goto(`/services/${service}/plan`))?.status()).toBe(404)
    await expect(other.getByRole("heading", { name: "ページが見つかりません" })).toBeVisible()
    expect((await directories(other, service, query)).status()).toBe(404)
    expect((await send(other, service)).status()).toBe(404)
  }

  // Nothing that was refused was stored.
  await openPlan(owner, id)
  await expect(owner.getByText("e2e-sent")).toHaveCount(0)
  expect((await send(owner, id)).status()).toBe(200)
})

test("a query of the directories that makes no sense is refused and is no error of the server", async ({ browser, baseURL }) => {
  const { page, id } = await planPage(browser, baseURL, tree())
  const asked = page.waitForRequest((request) => request.url().includes("/plan/directories"))
  await opener(page, "/data/e2e/big").click()
  const scanId = new URL((await asked).url()).searchParams.get("scan") ?? ""

  const bad = ["under=big&offset=-1", "under=big&offset=1.5", "under=big&offset=abc", "under=big&offset=1e30", "under=big%00&offset=0"]
  const statuses: Record<string, number> = {}
  for (const query of bad) statuses[query] = (await page.request.get(`/services/${id}/plan/directories?scan=${scanId}&${query}`)).status()
  expect(Object.entries(statuses).filter(([, status]) => status >= 500)).toStrictEqual([])
})

async function setupPage(browser: Browser, baseURL: string | undefined): Promise<{ page: Page, id: string }> {
  const page = await signedIn(browser, OWNER_A, baseURL)
  await register(page, "e2e の送る form")
  await page.waitForLoadState("networkidle")
  return { page, id: serviceIdOf(page) }
}

/** Opens the part with the form of the scan file, which is closed when the screen opens. */
async function openUpload(page: Page): Promise<void> {
  const form = page.getByLabel("scan 結果のファイル")
  if (!await form.isVisible()) await page.getByText("ホストが Zuke に接続できないとき").click()
  await expect(form).toBeVisible()
}

async function pickFile(page: Page, content: Buffer): Promise<void> {
  await openUpload(page)
  await page.getByLabel("scan 結果のファイル").setInputFiles({ name: "scan.jsonl.gz", mimeType: "application/gzip", buffer: content })
}

/** The message of the form. The blocks of commands on the screen have live regions of their own, which are empty. */
const sent = (page: Page): Locator => page.getByRole("status").filter({ hasText: "保存" })

const sendButton = (page: Page): Locator => page.getByRole("button", { name: "送信", exact: true })

test("a scan result file sent from the setup screen is listed, and sending it again is no error", async ({ browser, baseURL }) => {
  const { page, id } = await setupPage(browser, baseURL)
  await expect(page.getByLabel("scan 結果のファイル")).toBeHidden()
  await openUpload(page)
  await expect(sendButton(page)).toBeDisabled()
  await pickFile(page, gzipSync(`${tree("e2e-file-host", "/data/from-file").join("\n")}\n`))
  await sendButton(page).click()

  await expect(sent(page)).toContainText("scan 結果を保存しました。")
  const table = page.getByRole("table", { name: "scan 結果" })
  await expect(table.getByRole("row").filter({ hasText: "/data/from-file" })).toContainText("e2e-file-host")

  await sendButton(page).click()
  await expect(sent(page)).toContainText("すでに保存されています")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(table.getByRole("row")).toHaveCount(2)

  await sent(page).getByRole("link", { name: "ポリシーを決める" }).click()
  await page.waitForURL(`**/services/${id}/plan`)
  await expect(choice(page, "/data/from-file")).toBeVisible()
})

test("a file that is no scan result is refused and stores nothing", async ({ browser, baseURL }) => {
  const { page } = await setupPage(browser, baseURL)
  const lines = tree()
  const wrong = [
    Buffer.from("this is not a scan result"),
    Buffer.alloc(0),
    gzipSync("hello\n"),
    // Cut off before the line of the scanned directory.
    gzipSync(`${lines.slice(0, -1).join("\n")}\n`),
  ]
  for (const content of wrong) {
    await pickFile(page, content)
    await sendButton(page).click()
    await expect(page.getByRole("alert")).toBeVisible()
  }
  const id = serviceIdOf(page)
  await page.reload()
  await expect(page.getByRole("table", { name: "scan 結果" })).toHaveCount(0)
  await openPlan(page, id)
  await expect(page.getByText("まだありません。ホストで scan を実行してください。")).toBeVisible()
})

test("the refusal of a wrong file is in Japanese only", async ({ browser, baseURL }) => {
  const { page } = await setupPage(browser, baseURL)
  await pickFile(page, Buffer.from("this is not a scan result"))
  await sendButton(page).click()

  await expect(page.getByRole("alert")).toContainText("scan 結果のファイルとして読み取れませんでした")
  // No English sentence among the words of the screen.
  expect(await page.getByRole("alert").innerText()).not.toMatch(/(\b[a-z]+ ){3}/)
})

test("the screen of the policies and the setup screen run under their Content-Security-Policy with nothing refused", async ({ browser, baseURL }) => {
  await seedDestinations()
  const page = await signedIn(browser, OWNER_A, baseURL)
  const refused: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") refused.push(message.text())
  })
  page.on("pageerror", (error) => refused.push(String(error)))
  await register(page, "e2e の policy")
  const id = serviceIdOf(page)
  await seedScan(id, tree())

  const response = await page.goto(`/services/${id}/plan`)
  expect(response?.headers()["content-security-policy"]).toContain("style-src 'self';")
  await page.waitForLoadState("networkidle")
  await opener(page, "/data/e2e/alpha").click()
  await opener(page, "/data/e2e/big").click()
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await expect(estimateOf(page, "e2e の保存先 1").getByRole("img")).toBeVisible()
  await expect(page.locator("select[aria-label^='/data/e2e/big/']")).toHaveCount(100)
  // The dialog of a removal is drawn too.
  await page.getByRole("table", { name: "scan 結果" }).getByRole("button", { name: "削除", exact: true }).click()
  await page.getByRole("dialog").getByRole("button", { name: "キャンセル" }).click()
  await expect(page.locator("[style]")).toHaveCount(0)

  await page.goto(`/services/${id}/setup`)
  await page.waitForLoadState("networkidle")
  await pickFile(page, gzipSync(`${tree("e2e-file-host", "/data/from-file").join("\n")}\n`))
  await sendButton(page).click()
  await expect(sent(page)).toContainText("保存しました")

  expect(refused).toStrictEqual([])
})

test("a policy that copies a directory of one host cannot be chosen for a directory of another", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree("e2e-host-a", "/data/a"), tree("e2e-host-b", "/data/b"))
  const option = (path: string, policy: string) => choice(page, path).locator("option", { hasText: new RegExp(`^${policy} \\(`) })

  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "weekly の保存先").selectOption("e2e-two")
  await choose(page, "e2e-host-a の /data/a/alpha", "daily")
  await expect(option("e2e-host-b の /data/b", "daily")).toBeDisabled()
  await expect(option("e2e-host-b の /data/b/alpha", "daily")).toBeDisabled()
  await expect(option("e2e-host-b の /data/b", "daily")).toContainText("e2e-host-a で使用中")
  await expect(option("e2e-host-a の /data/a/beta", "daily")).toBeEnabled()
  await expect(option("e2e-host-b の /data/b/alpha", "weekly")).toBeEnabled()
  await choose(page, "e2e-host-b の /data/b/alpha", "weekly")
  await expect(option("e2e-host-a の /data/a", "weekly")).toBeDisabled()
  await save(page, id)

  await openPlan(page, id)
  await expect(option("e2e-host-b の /data/b", "daily")).toBeDisabled()
  // Taking the choice away frees the policy for the other host.
  await choice(page, "e2e-host-a の /data/a/alpha").selectOption("")
  await expect(option("e2e-host-b の /data/b", "daily")).toBeEnabled()
})

const commandRow = (page: Page, n: number): Locator => page.getByRole("group", { name: `事前コマンド (${n} 行目)`, exact: true })
const commandRows = (page: Page): Locator => page.getByRole("group", { name: /^事前コマンド \(\d+ 行目\)$/ })
const lineOf = (page: Page, n: number): Locator => commandRow(page, n).getByLabel("コマンド", { exact: true })
const whenOf = (page: Page, n: number): Locator => commandRow(page, n).getByLabel("ポリシー", { exact: true })
const cwdOf = (page: Page, n: number): Locator => commandRow(page, n).getByLabel("作業 directory", { exact: true })
const timeoutOf = (page: Page, n: number): Locator => commandRow(page, n).getByLabel("timeout", { exact: true })
const envOf = (page: Page, n: number): Locator => commandRow(page, n).getByLabel("環境変数", { exact: true })
const commandDetailButton = (page: Page, n: number): Locator => page.getByRole("button", { name: `詳細設定 (${n} 行目のコマンド)`, exact: true })
const addCommand = (page: Page): Locator => page.getByRole("button", { name: "コマンドを追加", exact: true })
const up = (page: Page, n: number): Locator => page.getByRole("button", { name: `上へ (${n} 行目のコマンド)`, exact: true })
const down = (page: Page, n: number): Locator => page.getByRole("button", { name: `下へ (${n} 行目のコマンド)`, exact: true })
/** The reasons that the card of the save button lists. */
const reasons = (page: Page): Locator => page.getByText("保存できません。次の点を直してください。").locator("xpath=following-sibling::ul/li")

const detailButton = (page: Page, n: number): Locator => page.getByRole("button", { name: `詳細設定 (${n} 行目のポリシー)`, exact: true })
const details = (page: Page, policy: string): Locator => page.getByRole("group", { name: `${policy} の詳細設定`, exact: true })
const maxRemovedOf = (page: Page, policy: string): Locator => details(page, policy).getByLabel("削除の上限 (%)", { exact: true })
const lockOf = (page: Page, policy: string): Locator => details(page, policy).getByLabel("lock ファイル", { exact: true })
const keyOf = (page: Page, policy: string): Locator => details(page, policy).getByLabel("鍵ファイル", { exact: true })

async function seedS3Destination(name: string, label: string): Promise<void> {
  await createDestination(getDb(), ADMIN, {
    name,
    label,
    place: { type: "s3", endpoint: "https://s3.example.org", bucket: "e2e-bucket", prefix: null, region: null, storageClass: null },
    capacityBytes: 1000 * TIB,
    prices: { source: "manual", storageYenPerTibMonth: 1000, restoreYenPerTib: 500 },
    description: "",
  })
}

interface ShownHostConfig {
  service: { id: string, label: string }
  server: { url: string, token: string }
  before?: { command: string[] }[]
  policies: {
    name: string
    max_removed?: string
    lock_file?: string
    before?: { command: string[] }[]
    sources: { name: string, path: string }[]
  }[]
}

const hostGroup = (page: Page, host: string): Locator => page.getByRole("group", { name: `ホスト ${host}`, exact: true })
/** The groups of the files of the hosts. A group of a copy that a host sent is named `ホスト <host> の写し`. */
const HOST_FILE_GROUPS = /^ホスト \S+$/

/** The configuration file of a host, as the setup screen shows it. */
async function shownHostConfig(page: Page, host: string): Promise<ShownHostConfig> {
  const region = page.getByRole("region", { name: `${host} の zuke.json`, exact: true })
  await expect(region).toBeVisible()
  return JSON.parse(await region.textContent() ?? "") as ShownHostConfig
}

test("a new command starts empty and blocks the save until a line is typed, and a pipe that can hide a failure is cautioned", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await expect(commandRows(page)).toHaveCount(0)
  await addCommand(page).click()

  await expect(commandRows(page)).toHaveCount(1)
  await expect(lineOf(page, 1)).toHaveValue("")
  // The other values of a command are shown when its detailed settings are opened.
  await expect(commandDetailButton(page, 1)).toHaveAttribute("aria-expanded", "false")
  for (const box of [cwdOf(page, 1), timeoutOf(page, 1), envOf(page, 1)]) await expect(box).toHaveCount(0)
  await commandDetailButton(page, 1).click()
  await expect(cwdOf(page, 1)).toHaveValue("")
  await expect(timeoutOf(page, 1)).toHaveValue("")
  await expect(envOf(page, 1)).toHaveValue("")
  await expect(whenOf(page, 1).locator("option:checked")).toHaveText("全てのポリシー")
  await expect(saveButton(page)).toBeDisabled()
  await expect(reasons(page)).toHaveText(["事前コマンド (1 行目): コマンドを入力してください。不要な行は、削除してください。"])
  await expect(commandRow(page, 1).getByRole("alert")).toContainText("コマンドを入力してください。")

  // Spaces alone are no command.
  await lineOf(page, 1).fill("   ")
  await expect(saveButton(page)).toBeDisabled()

  await lineOf(page, 1).fill("echo ok")
  await expect(saveButton(page)).toBeEnabled()
  await expect(reasons(page)).toHaveCount(0)
  await expect(commandRow(page, 1).getByRole("alert")).toHaveCount(0)

  const caution = commandRow(page, 1).getByText(/^pipe \(\|\)/)
  await expect(caution).toHaveCount(0)
  for (const [line, shown] of [
    ["pg_dump mydb | gzip > /tmp/d.gz", true],
    ["a|b", true],
    ["test -f x || echo no", false],
    ["a || b | c", true],
    ["set -o pipefail; a | b", false],
    ["echo 1 >| /tmp/f", false],
  ] as const) {
    await lineOf(page, 1).fill(line)
    await expect(caution, line).toHaveCount(shown ? 1 : 0)
    // A caution does not stop the save.
    await expect(saveButton(page)).toBeEnabled()
  }
})

test("a command moves behind the commands for every policy when a policy is chosen, and moves only inside its group", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  for (const [n, line] of ["first", "second", "third", "fourth"].entries()) {
    await addCommand(page).click()
    await lineOf(page, n + 1).fill(line)
  }
  await commandDetailButton(page, 1).click()
  await cwdOf(page, 1).fill("/srv/first")
  await timeoutOf(page, 1).fill("5m")
  await envOf(page, 1).fill("WHO=first")

  const lines = async (): Promise<string[]> => {
    const count = await commandRows(page).count()
    return Promise.all(Array.from({ length: count }, (_, n) => lineOf(page, n + 1).inputValue()))
  }

  // The policy that comes later in the table is chosen first.
  await whenOf(page, 1).selectOption({ label: "weekly" })
  expect(await lines()).toStrictEqual(["second", "third", "fourth", "first"])
  await whenOf(page, 2).selectOption({ label: "daily" })
  expect(await lines()).toStrictEqual(["second", "fourth", "third", "first"])
  await expect(whenOf(page, 3).locator("option:checked")).toHaveText("daily")
  await expect(whenOf(page, 4).locator("option:checked")).toHaveText("weekly")
  // The other values went with their command.
  await expect(cwdOf(page, 4)).toHaveValue("/srv/first")
  await expect(timeoutOf(page, 4)).toHaveValue("5m")
  await expect(envOf(page, 4)).toHaveValue("WHO=first")
  await expect(cwdOf(page, 1)).toHaveCount(0)

  // Groups: rows 1 and 2 for every policy, row 3 of daily, row 4 of weekly.
  await expect(up(page, 1)).toBeDisabled()
  await expect(down(page, 1)).toBeEnabled()
  await expect(up(page, 2)).toBeEnabled()
  await expect(down(page, 2)).toBeDisabled()
  for (const n of [3, 4]) {
    await expect(up(page, n)).toBeDisabled()
    await expect(down(page, n)).toBeDisabled()
  }

  await down(page, 1).click()
  expect(await lines()).toStrictEqual(["fourth", "second", "third", "first"])
  await up(page, 2).click()
  expect(await lines()).toStrictEqual(["second", "fourth", "third", "first"])

  await whenOf(page, 4).selectOption({ label: "daily" })
  // It keeps its place among the commands as they were before the choice, which is after the other command of daily.
  expect(await lines()).toStrictEqual(["second", "fourth", "third", "first"])
  await up(page, 4).click()
  expect(await lines()).toStrictEqual(["second", "fourth", "first", "third"])
  await expect(cwdOf(page, 3)).toHaveValue("/srv/first")
  await expect(envOf(page, 3)).toHaveValue("WHO=first")
  await expect(cwdOf(page, 4)).toHaveCount(0)

  // The order of the policies decides the order of their groups, not the order of the choices.
  await whenOf(page, 3).selectOption({ label: "monthly" })
  await whenOf(page, 3).selectOption({ label: "weekly" })
  expect(await lines()).toStrictEqual(["second", "fourth", "third", "first"])

  await page.getByRole("button", { name: "削除 (2 行目のコマンド)", exact: true }).click()
  expect(await lines()).toStrictEqual(["second", "third", "first"])
})

test("a wrong directory, time limit or environment of a command blocks the save until it is fixed", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await addCommand(page).click()
  await lineOf(page, 1).fill("echo ok")
  await expect(saveButton(page)).toBeEnabled()
  await commandDetailButton(page, 1).click()

  const refused = async (box: Locator, wrong: string, right: string, reason: RegExp) => {
    await box.fill(wrong)
    await expect(saveButton(page), wrong).toBeDisabled()
    await expect(reasons(page), wrong).toHaveCount(1)
    await expect(reasons(page), wrong).toHaveText(reason)
    await expect(commandRow(page, 1).getByRole("alert"), wrong).toHaveText(reason)
    await expect(box).toHaveAttribute("aria-invalid", "true")
    // A command with a refused value cannot be closed.
    await commandDetailButton(page, 1).click()
    await expect(commandDetailButton(page, 1)).toHaveAttribute("aria-expanded", "true")
    await expect(box).toBeVisible()
    await box.fill(right)
    await expect(saveButton(page), right).toBeEnabled()
    await expect(commandRow(page, 1).getByRole("alert")).toHaveCount(0)
  }

  for (const wrong of ["srv/dump", "./dump", "~/dump", " /srv"]) {
    await refused(cwdOf(page, 1), wrong, "/srv/dump", /作業 directory は、\/ で始まる path/)
  }
  for (const wrong of ["90x", "0s", "0h0m", "30", "1.5h", "-1h", "h"]) {
    await refused(timeoutOf(page, 1), wrong, "1h30m", /timeout は、30m や 1h/)
  }
  for (const wrong of ["A B=1", "1A=1", "A", "=1", "A-B=1", " A=1"]) {
    await refused(envOf(page, 1), wrong, "A=1", /名前=値 の形で入力してください。/)
  }
  await refused(envOf(page, 1), "A=1\nA=2", "A=1\nB=2", /環境変数 A が重複しています。/)

  // An empty value, a value with `=` and blank lines are fine.
  await envOf(page, 1).fill("A=\n\nB=x=y\n")
  await expect(saveButton(page)).toBeEnabled()
  await cwdOf(page, 1).fill("")
  await timeoutOf(page, 1).fill("")
  await expect(saveButton(page)).toBeEnabled()
})

test("the detailed settings open and close, and the key file is asked only for an S3 destination", async ({ browser, baseURL }) => {
  await seedDestination("e2e-local", "e2e の local")
  await seedS3Destination("e2e-s3", "e2e の s3")
  const { page } = await planPage(browser, baseURL, tree())

  await expect(detailButton(page, 1)).toHaveAttribute("aria-expanded", "false")
  await expect(details(page, "daily")).toHaveCount(0)
  await detailButton(page, 1).click()
  await expect(detailButton(page, 1)).toHaveAttribute("aria-expanded", "true")
  await expect(details(page, "daily")).toBeVisible()
  await expect(details(page, "weekly")).toHaveCount(0)
  await expect(keyOf(page, "daily")).toHaveCount(0)
  await detailButton(page, 1).click()
  await expect(detailButton(page, 1)).toHaveAttribute("aria-expanded", "false")
  await expect(details(page, "daily")).toHaveCount(0)
  await expect(page.getByText("変更あり", { exact: true })).toHaveCount(0)

  await detailButton(page, 1).click()
  await field(page, "daily の保存先").selectOption("e2e-local")
  await expect(keyOf(page, "daily")).toHaveCount(0)
  await field(page, "daily の保存先").selectOption("e2e-s3")
  await expect(keyOf(page, "daily")).toBeVisible()
  await keyOf(page, "daily").fill("keys/s3")
  await expect(saveButton(page)).toBeDisabled()
  await expect(reasons(page)).toHaveText(["daily: 鍵ファイルは、/ で始まる path で入力してください。"])
  await keyOf(page, "daily").fill("/etc/zuke/s3.credentials")
  await expect(saveButton(page)).toBeEnabled()

  await detailButton(page, 1).click()
  await expect(page.getByText("変更あり", { exact: true })).toHaveCount(1)

  // The typed file goes away with the S3 destination, so the row has nothing that was changed.
  await field(page, "daily の保存先").selectOption("e2e-local")
  await expect(page.getByText("変更あり", { exact: true })).toHaveCount(0)
  await field(page, "daily の保存先").selectOption("e2e-s3")
  await detailButton(page, 1).click()
  await expect(keyOf(page, "daily")).toHaveValue("")
})

test("the limit of removed files takes whole numbers from 0 to 100, and the lock file takes an absolute path", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await detailButton(page, 1).click()
  const box = maxRemovedOf(page, "daily")

  for (const wrong of ["101", "-1", "1.5"]) {
    // Typed key by key, as an owner types it.
    await box.fill("")
    await box.pressSequentially(wrong)
    await expect(box).toHaveValue(wrong)
    await expect(saveButton(page), wrong).toBeDisabled()
    await expect(reasons(page), wrong).toHaveText(["daily: 削除の上限は、0 から 100 までの整数で入力してください。"])
    await expect(details(page, "daily").getByRole("alert")).toContainText("0 から 100 までの整数")
  }
  for (const right of ["100", "", "0"]) {
    await box.fill(right)
    await expect(box).toHaveValue(right)
    await expect(saveButton(page), right).toBeEnabled()
  }

  await lockOf(page, "daily").fill("run/daily.lock")
  await expect(saveButton(page)).toBeDisabled()
  await expect(reasons(page)).toHaveText(["daily: lock ファイルは、/ で始まる path で入力してください。"])
  await lockOf(page, "daily").fill("")
  await expect(saveButton(page)).toBeEnabled()

  // 0 is a value of its own and not an empty box.
  await save(page, id)
  expect((await shownHostConfig(page, "e2e-host")).policies[0]?.max_removed).toBe("0%")
  await openPlan(page, id)
  await expect(maxRemovedOf(page, "daily")).toHaveValue("0")
})

test("a saved plan with commands and detailed settings is written in the file of the host and read back as typed", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await page.goto(`/services/${id}/setup`)
  await expect(page.getByText("ポリシーを保存すると、ホストに置く設定がここに表示されます。")).toBeVisible()
  await expect(page.getByRole("group", { name: /^ホスト / })).toHaveCount(0)
  await openPlan(page, id)

  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "daily の開始時刻").fill("03:40")
  await field(page, "daily の保持数").fill("14")
  await choose(page, "/data/e2e/alpha", "daily")
  await detailButton(page, 1).click()
  await maxRemovedOf(page, "daily").fill("20")
  await lockOf(page, "daily").fill("/var/lock/e2e daily.lock")

  await addCommand(page).click()
  await lineOf(page, 1).fill("echo for every policy")
  await addCommand(page).click()
  await lineOf(page, 2).fill("pg_dump -Fc mydb > /data/e2e/alpha/mydb.dump")
  await whenOf(page, 2).selectOption({ label: "daily" })
  await commandDetailButton(page, 2).click()
  await cwdOf(page, 2).fill("/data/e2e/alpha")
  await timeoutOf(page, 2).fill("2h30m")
  await envOf(page, 2).fill("TZ=Asia/Tokyo\nPGOPTIONS=-c statement_timeout=0")
  await save(page, id)

  const config = await shownHostConfig(page, "e2e-host")
  expect(config).toStrictEqual({
    service: { id, label: "e2e の調整" },
    server: { url: expect.any(String) as unknown, token: expect.any(String) as unknown },
    before: [{ command: ["/bin/sh", "-c", "echo for every policy"] }],
    policies: [{
      name: "daily",
      every: "1d",
      keep_snapshots: 14,
      max_removed: "20%",
      lock_file: "/var/lock/e2e daily.lock",
      before: [{
        command: ["/bin/sh", "-c", "pg_dump -Fc mydb > /data/e2e/alpha/mydb.dump"],
        cwd: "/data/e2e/alpha",
        env: { TZ: "Asia/Tokyo", PGOPTIONS: "-c statement_timeout=0" },
        timeout: "2h30m",
      }],
      sources: [{ name: "alpha", path: "/data/e2e/alpha" }],
      destination: { name: "e2e-one", type: "local", path: `/mnt/e2e/${id}` },
    }],
  })
  await expect(page.getByRole("region", { name: "e2e-host の crontab の行", exact: true }))
    .toHaveText("40 3 * * * <zuke の path> run --config <zuke.json の path> --policy daily")
  await expect(page.getByRole("region", { name: "e2e-host で初回を実行するコマンド", exact: true }))
    .toHaveText("zuke run --config <zuke.json の path> --policy daily --dry-run\nzuke run --config <zuke.json の path> --policy daily", { useInnerText: true })
  await expect(hostGroup(page, "e2e-host").getByRole("table", { name: "e2e-host に必要な準備" })).toContainText(`/mnt/e2e/${id}`)
  await expect(hostGroup(page, "e2e-host").getByRole("link", { name: "zuke.json をダウンロード" }).first())
    .toHaveAttribute("href", `/services/${id}/zuke.json?host=e2e-host`)

  await openPlan(page, id)
  await expect(commandRows(page)).toHaveCount(2)
  await expect(lineOf(page, 1)).toHaveValue("echo for every policy")
  await expect(whenOf(page, 1).locator("option:checked")).toHaveText("全てのポリシー")
  // The command with no other value starts closed, and the one with values starts open.
  await expect(commandDetailButton(page, 1)).toHaveAttribute("aria-expanded", "false")
  await expect(cwdOf(page, 1)).toHaveCount(0)
  await expect(commandDetailButton(page, 2)).toHaveAttribute("aria-expanded", "true")
  await expect(lineOf(page, 2)).toHaveValue("pg_dump -Fc mydb > /data/e2e/alpha/mydb.dump")
  await expect(whenOf(page, 2).locator("option:checked")).toHaveText("daily")
  await expect(cwdOf(page, 2)).toHaveValue("/data/e2e/alpha")
  await expect(timeoutOf(page, 2)).toHaveValue("2h30m")
  await expect(envOf(page, 2)).toHaveValue("TZ=Asia/Tokyo\nPGOPTIONS=-c statement_timeout=0")
  await expect(detailButton(page, 1)).toHaveAttribute("aria-expanded", "true")
  await expect(detailButton(page, 2)).toHaveAttribute("aria-expanded", "false")
  await expect(maxRemovedOf(page, "daily")).toHaveValue("20")
  await expect(lockOf(page, "daily")).toHaveValue("/var/lock/e2e daily.lock")
  await expect(saveButton(page)).toBeEnabled()
  await expect(page.getByText("未保存の変更あり")).toHaveCount(0)
})

test("a command line with quotes, backslashes and markup is in the downloaded file exactly as typed", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  const every = `  printf '%s\\n' "a\\b" 'it''s' <in >out 2>&1 && echo "$HOME" \${X:-y} \`id\` # \\  `
  const one = `echo "</pre></script><b>&amp;&lt;</b>" 'バックアップ 🗄 ｱ\u3000全角' \\u0041 {"k":"v"}; echo %s \\`
  await addCommand(page).click()
  await lineOf(page, 1).fill(every)
  await addCommand(page).click()
  await lineOf(page, 2).fill(one)
  await whenOf(page, 2).selectOption({ label: "daily" })
  await save(page, id)

  const answer = await page.request.get(`/services/${id}/zuke.json?host=e2e-host`)
  expect(answer.status()).toBe(200)
  expect(answer.headers()["cache-control"]).toContain("no-store")
  const file = await answer.json() as ShownHostConfig
  expect(file.before).toStrictEqual([{ command: ["/bin/sh", "-c", every] }])
  expect(file.policies[0]?.before).toStrictEqual([{ command: ["/bin/sh", "-c", one] }])
  expect(await shownHostConfig(page, "e2e-host")).toStrictEqual(file)

  await openPlan(page, id)
  await expect(lineOf(page, 1)).toHaveValue(every)
  await expect(lineOf(page, 2)).toHaveValue(one)
  await expect(page.getByText("未保存の変更あり")).toHaveCount(0)
})

test("a plan of two hosts gives each host a file with its own policy and the commands for every policy", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree("e2e-host-a", "/data/a"), tree("e2e-host-b", "/data/b"))
  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "weekly の保存先").selectOption("e2e-two")
  await choose(page, "e2e-host-a の /data/a/alpha", "daily")
  await choose(page, "e2e-host-b の /data/b/beta", "weekly")
  await addCommand(page).click()
  await lineOf(page, 1).fill("echo everywhere")
  await addCommand(page).click()
  await lineOf(page, 2).fill("echo only-b")
  await whenOf(page, 2).selectOption({ label: "weekly" })
  await save(page, id)

  await expect(hostGroup(page, "e2e-host-a").first()).toBeVisible()
  const names = await page.getByRole("group", { name: HOST_FILE_GROUPS }).evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))
  expect([...new Set(names)]).toStrictEqual(["ホスト e2e-host-a", "ホスト e2e-host-b"])
  // Steps 5, 6 and 7 each have the group of each host.
  expect(names).toHaveLength(6)

  const a = await shownHostConfig(page, "e2e-host-a")
  const b = await shownHostConfig(page, "e2e-host-b")
  expect(a.policies.map((one) => one.name)).toStrictEqual(["daily"])
  expect(b.policies.map((one) => one.name)).toStrictEqual(["weekly"])
  expect(a.policies[0]?.sources).toStrictEqual([{ name: "alpha", path: "/data/a/alpha" }])
  expect(b.policies[0]?.sources).toStrictEqual([{ name: "beta", path: "/data/b/beta" }])
  for (const file of [a, b]) expect(file.before).toStrictEqual([{ command: ["/bin/sh", "-c", "echo everywhere"] }])
  expect(a.policies[0]?.before).toBeUndefined()
  expect(b.policies[0]?.before).toStrictEqual([{ command: ["/bin/sh", "-c", "echo only-b"] }])
  await expect(page.getByRole("region", { name: "e2e-host-a の crontab の行", exact: true })).not.toContainText("weekly")
  await expect(page.getByRole("region", { name: "e2e-host-b の crontab の行", exact: true })).not.toContainText("daily")

  for (const [host, file] of [["e2e-host-a", a], ["e2e-host-b", b]] as const) {
    const answer = await page.request.get(`/services/${id}/zuke.json?host=${host}`)
    expect(await answer.json()).toStrictEqual(file)
  }
  for (const host of ["e2e-host", "e2e-host-c", "", "E2E-HOST-A", "%00"]) {
    expect((await page.request.get(`/services/${id}/zuke.json?host=${host}`)).status(), host).toBe(404)
  }
  const first = await page.request.get(`/services/${id}/zuke.json`)
  expect(first.status()).toBe(200)
  const firstFile = await first.json() as Partial<ShownHostConfig>
  expect(firstFile.service?.id).toBe(id)
  expect(firstFile.policies).toBeUndefined()
  expect(firstFile.before).toBeUndefined()
})

test("removing a policy removes its commands, and the plan can still be saved", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await addCommand(page).click()
  await lineOf(page, 1).fill("echo everywhere")
  await addCommand(page).click()
  await lineOf(page, 2).fill("echo of-weekly")
  await whenOf(page, 2).selectOption({ label: "weekly" })
  await addCommand(page).click()
  // Every policy has no line yet, so the new command is row 2.
  await lineOf(page, 2).fill("echo of-daily")
  await whenOf(page, 2).selectOption({ label: "daily" })
  await save(page, id)
  await openPlan(page, id)
  await expect(commandRows(page)).toHaveCount(3)

  await page.getByRole("button", { name: "削除 (2 行目のポリシー)", exact: true }).click()
  await expect(commandRows(page)).toHaveCount(2)
  await expect(lineOf(page, 1)).toHaveValue("echo everywhere")
  await expect(lineOf(page, 2)).toHaveValue("echo of-daily")
  await expect(whenOf(page, 2).locator("option")).toHaveText(["全てのポリシー", "daily", "monthly"])
  await expect(saveButton(page)).toBeEnabled()
  await save(page, id)

  await openPlan(page, id)
  await expect(commandRows(page)).toHaveCount(2)
  await expect(lineOf(page, 2)).toHaveValue("echo of-daily")
  await expect(whenOf(page, 2).locator("option:checked")).toHaveText("daily")
})

test("an administrator who is no owner is given neither the files of the hosts nor the token", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page: owner, id } = await planPage(browser, baseURL, tree())
  await field(owner, "daily の保存先").selectOption("e2e-one")
  await choose(owner, "/data/e2e/alpha", "daily")
  await addCommand(owner).click()
  await lineOf(owner, 1).fill("echo e2e-command-of-the-owner")
  await save(owner, id)
  const { token } = (await shownHostConfig(owner, "e2e-host")).server
  expect(token.length).toBeGreaterThan(10)

  await makeAdmin(ADMIN)
  const admin = await signedIn(browser, ADMIN, baseURL)
  for (const query of ["?host=e2e-host", "", "?host=no-such-host"]) {
    const answer = await admin.request.get(`/services/${id}/zuke.json${query}`, { maxRedirects: 0 })
    expect(answer.status(), query).toBe(403)
    expect(await answer.text()).not.toContain(token)
  }
  expect((await admin.goto(`/services/${id}/setup`))?.status()).toBe(200)
  await expect(admin.getByRole("heading", { name: "ホストの現在の設定" })).toBeVisible()
  await expect(admin.getByRole("group", { name: HOST_FILE_GROUPS })).toHaveCount(0)
  // The whole document, which has the data that the script reads too.
  const document = await admin.content()
  expect(document).not.toContain(token)
  expect(document).not.toContain("e2e-command-of-the-owner")
  const data = await admin.request.get(`/services/${id}/setup.data`)
  expect(await data.text()).not.toContain(token)

  const other = await signedIn(browser, OWNER_B, baseURL)
  expect((await other.request.get(`/services/${id}/zuke.json?host=e2e-host`, { maxRedirects: 0 })).status()).toBe(404)
})

test("the overview says that a size is over the estimate only when it is, and the screen of the policies keeps the estimate of a day", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  const note = page.getByText(/^サイズ 4\.00 TiB、変更量/)
  const daily = /変更量 ([\d.,]+ \S+?)\/日/.exec(await note.innerText())?.[1] ?? "no estimate"
  // What the estimate is made of is behind a closed part.
  const estimate = estimateOf(page, "e2e の保存先 1")
  await expect(estimate.getByText("daily の最新のコピー")).toBeHidden()
  await estimate.getByText("内訳").click()
  await expect(estimate.getByText("daily の最新のコピー")).toBeVisible()
  await save(page, id)

  const config = await shownConfig(page)
  await sendRun(page, config, { id: randomUUID(), destination: "e2e-one", currentBytes: GIB, historyBytes: 0 })
  await page.goto(`/services/${id}`)
  const table = page.getByRole("table", { name: "ポリシー", exact: true })
  await expect(table.getByRole("row").filter({ hasText: "e2e-host" })).toContainText("1.00 GiB")
  await expect(table.getByRole("columnheader", { name: /変更量|見積もり/ })).toHaveCount(0)
  await expect(table.getByText("見積もりの")).toHaveCount(0)

  await sendRun(page, config, { id: randomUUID(), destination: "e2e-one", currentBytes: 100 * TIB, historyBytes: 0, startedAt: "2026-12-24T19:00:00Z", finishedAt: "2026-12-24T19:36:00Z" })
  await page.reload()
  await expect(table.getByText(/サイズが、見積もりの [\d.,]+ TiB を超えています。/)).toBeVisible()

  await openPlan(page, id)
  await expect(page.getByText(/^サイズ 4\.00 TiB、変更量/)).toContainText(`変更量 ${daily}/日`)
})

test("a plan with commands and open detailed settings runs under the Content-Security-Policy with nothing refused", async ({ browser, baseURL }) => {
  await seedS3Destination("e2e-s3", "e2e の s3")
  const page = await signedIn(browser, OWNER_A, baseURL)
  const refused: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") refused.push(message.text())
  })
  page.on("pageerror", (error) => refused.push(String(error)))
  await register(page, "e2e の policy")
  const id = serviceIdOf(page)
  await seedScan(id, tree())

  await openPlan(page, id)
  await field(page, "daily の保存先").selectOption("e2e-s3")
  await choose(page, "/data/e2e/alpha", "daily")
  await detailButton(page, 1).click()
  await keyOf(page, "daily").fill("/etc/zuke/key")
  await addCommand(page).click()
  await expect(commandRow(page, 1).getByRole("alert")).toBeVisible()
  await lineOf(page, 1).fill("a | b")
  await expect(commandRow(page, 1).getByText(/^pipe \(\|\)/)).toBeVisible()
  await expect(page.locator("[style]")).toHaveCount(0)
  await save(page, id)

  await page.waitForLoadState("networkidle")
  await expect(page.getByRole("region", { name: "e2e-host の crontab の行", exact: true })).toBeVisible()
  await expect(hostGroup(page, "e2e-host").first().getByRole("table")).toContainText("/etc/zuke/key")
  await expect(page.locator("[style]")).toHaveCount(0)

  const response = await page.goto(`/services/${id}/plan`)
  expect(response?.headers()["content-security-policy"]).toContain("style-src 'self';")
  await page.waitForLoadState("networkidle")
  // The values of a saved plan are drawn by the server and then by the script.
  await expect(details(page, "daily")).toBeVisible()
  await expect(page.locator("[style]")).toHaveCount(0)
  await page.goto(`/services/${id}`)
  await page.waitForLoadState("networkidle")

  expect(refused).toStrictEqual([])
})

test("a row with a refused value that the owner tried to close stays open when the value is fixed", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await detailButton(page, 1).click()
  await maxRemovedOf(page, "daily").fill("101")
  // The row stays open for the refused value, and the button says so.
  await detailButton(page, 1).click()
  await expect(detailButton(page, 1)).toHaveAttribute("aria-expanded", "true")
  await maxRemovedOf(page, "daily").fill("10")

  // The box that the owner is typing into does not go away.
  await expect(maxRemovedOf(page, "daily")).toBeVisible()
})

test("a new policy starts closed also after an added policy with an open row was removed", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await page.getByRole("button", { name: "ポリシーを追加" }).click()
  await detailButton(page, 4).click()
  await page.getByRole("button", { name: "削除 (4 行目のポリシー)", exact: true }).click()
  await page.getByRole("button", { name: "ポリシーを追加" }).click()

  await expect(detailButton(page, 4)).toHaveAttribute("aria-expanded", "false")
})

test("text that is no number in the limit of removed files is refused and not taken as an empty box", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await detailButton(page, 1).click()
  const box = maxRemovedOf(page, "daily")

  // Each text is typed key by key into an empty box, as an owner types it.
  for (const text of ["1e", "-", "e", "+5", "1.5", "５", "1000"]) {
    await box.fill("")
    await expect(saveButton(page)).toBeEnabled()
    await box.pressSequentially(text)
    await expect(box).toHaveValue(text)
    await expect(saveButton(page)).toBeDisabled()
    await expect(reasons(page)).toHaveText(["daily: 削除の上限は、0 から 100 までの整数で入力してください。"])
  }

  // A box that is emptied after a wrong text is an empty box again.
  await box.fill("5")
  await box.press("e")
  await expect(saveButton(page)).toBeDisabled()
  await box.fill("")
  await expect(box).toHaveValue("")
  await expect(saveButton(page)).toBeEnabled()
  await box.fill(" 07 ")
  await expect(saveButton(page)).toBeEnabled()
})

test("a save from a screen that read again after another owner saved is refused", async ({ browser, baseURL }) => {
  await seedDestinations()
  const other = scanLines("e2e-host", "/data/other", [{ path: "x", size: GIB }], GIB)
  const { page: a, id } = await planPage(browser, baseURL, tree(), other)
  await tab(a, "設定").click()
  await a.getByLabel("追加する DDBJ account").fill(OWNER_B.accountName)
  await a.getByRole("button", { name: "担当者を追加" }).click()
  await expect(a.getByRole("status")).toContainText("担当者に追加しました")
  await openPlan(a, id)
  await field(a, "daily の保持数").fill("11")
  await save(a, id)

  // A opens the screen, and B saves after that.
  await openPlan(a, id)
  const b = await signedIn(browser, OWNER_B, baseURL)
  await openPlan(b, id)
  await field(b, "daily の保持数").fill("22")
  await save(b, id)

  // Removing a scan result makes the screen of A read again: it is given the revision that B made.
  await removeScan(a, "e2e-host", "/data/other")
  await field(a, "daily の保持数").fill("33")
  await saveButton(a).click()
  await expect(a.getByRole("alert")).toContainText("別の担当者が先に保存しました。")
  expect(new URL(a.url()).pathname).toBe(`/services/${id}/plan`)

  await openPlan(b, id)
  await expect(field(b, "daily の保持数")).toHaveValue("22")
})

test("a line that writes a percent sign as a crontab does is cautioned", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  await addCommand(page).click()
  const caution = commandRow(page, 1).getByText("% の前の \\ は不要です。")

  await lineOf(page, 1).fill("pg_dump mydb > /data/$(date '+\\%Y\\%m\\%d').dump")
  await expect(caution).toBeVisible()
  // The line can be saved: the caution refuses nothing.
  await expect(saveButton(page)).toBeEnabled()

  await lineOf(page, 1).fill("pg_dump mydb > /data/$(date +%Y%m%d).dump")
  await expect(caution).toHaveCount(0)
})
