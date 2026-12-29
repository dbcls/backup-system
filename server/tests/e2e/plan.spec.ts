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
import { register, serviceIdOf, tab } from "./_screens"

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
const policyNames = (page: Page): Locator => page.getByLabel(/^ポリシーの名前 \(\d+ 行目\)$/)
const saveButton = (page: Page): Locator => page.getByRole("button", { name: "保存する", exact: true })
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
  return page.locator("section").filter({ has: page.getByRole("link", { name: label, exact: true }) })
}

async function monthlyYen(section: Locator): Promise<number> {
  const text = await section.locator("dt").filter({ hasText: /^月の費用$/ }).locator("xpath=following-sibling::dd").innerText()
  return Number(text.replace(/[,円\s]/g, ""))
}

async function save(page: Page, id: string): Promise<void> {
  await saveButton(page).click()
  await page.waitForURL(`**/services/${id}/setup`)
}

test("a service with no scan result says so and links to the setup screen, with no tree and no save button", async ({ browser, baseURL }) => {
  const { page, id } = await planPage(browser, baseURL)

  await expect(page.getByText("scan の結果は、まだ届いていません。")).toBeVisible()
  const link = page.locator("p").filter({ hasText: "の手順 3 で" }).getByRole("link", { name: "ホストへの導入" })
  await expect(link).toHaveAttribute("href", `/services/${id}/setup`)
  await expect(saveButton(page)).toHaveCount(0)
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "ポリシーを足す" })).toHaveCount(0)
})

test("the tree is in name order, opens a directory at a time, pages by 100 and does not read a branch twice", async ({ browser, baseURL }) => {
  const { page } = await planPage(browser, baseURL, tree())
  const asked: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/plan/directories")) asked.push(request.url())
  })

  expect(await shownPaths(page)).toStrictEqual(["/data/e2e", "/data/e2e/Zeta", "/data/e2e/alpha", "/data/e2e/beta", "/data/e2e/big"])
  await expect(page.getByText("読めなかったものが 2 個")).toBeVisible()

  await opener(page, "/data/e2e/alpha").click()
  await expect(choice(page, "/data/e2e/alpha/inner")).toBeVisible()
  await opener(page, "/data/e2e/alpha/inner").click()
  await expect(choice(page, "/data/e2e/alpha/inner/deep")).toBeVisible()
  await expect(opener(page, "/data/e2e/alpha/inner/deep")).toHaveCount(0)

  await opener(page, "/data/e2e/big").click()
  await expect(choice(page, "/data/e2e/big/d000")).toBeVisible()
  const under = page.locator("select[aria-label^='/data/e2e/big/']")
  await expect(under).toHaveCount(100)
  await expect(page.getByText("直下の directory 120 個のうち、100 個を表示しています。残りの 20 個は、合計 20.0 GiB です。")).toBeVisible()
  await page.getByRole("button", { name: "さらに 100 個を表示する" }).click()
  await expect(under).toHaveCount(120)
  await expect(page.getByRole("button", { name: "さらに 100 個を表示する" })).toHaveCount(0)
  await expect(page.getByText("残りの")).toHaveCount(0)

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
  await page.getByRole("button", { name: "さらに 100 個を表示する" }).click()
  await choose(page, "/data/e2e/big/d110", "daily")
  await save(page, id)

  await openPlan(page, id)
  const under = page.locator("select[aria-label^='/data/e2e/big/']")
  await expect(under).toHaveCount(101)
  await expect(choice(page, "/data/e2e/big/d110").locator("option:checked")).toContainText("daily")
  await expect(page.getByText("残りの 19 個は、合計 19.0 GiB です。")).toBeVisible()
  await page.getByRole("button", { name: "さらに 100 個を表示する" }).click()
  await expect(under).toHaveCount(120)
})

test("a new plan has daily, weekly and monthly at different times and no destination chosen", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())

  const names = policyNames(page)
  await expect(names).toHaveCount(3)
  for (const [index, [name, every, keep]] of [["daily", "1", "30"], ["weekly", "7", "8"], ["monthly", "31", "12"]].entries()) {
    await expect(names.nth(index)).toHaveValue(name ?? "")
    await expect(field(page, `${name} の写す間隔の日数`)).toHaveValue(every ?? "")
    await expect(field(page, `${name} の残す snapshot の数`)).toHaveValue(keep ?? "")
    await expect(field(page, `${name} の保存先`)).toHaveValue("")
  }
  const times = await Promise.all(["daily", "weekly", "monthly"].map((name) => field(page, `${name} の起動する時刻`).inputValue()))
  expect(new Set(times).size, times.join()).toBe(3)
  await expect(field(page, "weekly の起動する曜日")).toBeVisible()
  await expect(field(page, "daily の起動する曜日")).toHaveCount(0)
  await expect(page.getByText("保存していない変更があります")).toHaveCount(0)
})

test("choosing a policy for a directory is followed below it and changes the estimate at once", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page } = await planPage(browser, baseURL, tree())
  await opener(page, "/data/e2e/alpha").click()
  await opener(page, "/data/e2e/alpha/inner").click()

  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await expect(choice(page, "/data/e2e/alpha/inner").locator("option:checked")).toHaveText("上の directory に従う (daily)")
  await expect(choice(page, "/data/e2e/alpha/inner/deep").locator("option:checked")).toHaveText("上の directory に従う (daily)")
  await expect(choice(page, "/data/e2e/beta").locator("option:checked")).toHaveText("上の directory に従う (写さない)")
  await expect(page.getByText("保存していない変更があります")).toBeVisible()

  const section = estimateOf(page, "e2e の保存先 1")
  const all = await monthlyYen(section)
  // At least the latest copy of 4 TiB at 1,000 yen.
  expect(all).toBeGreaterThanOrEqual(4000)

  await choice(page, "/data/e2e/alpha/inner").selectOption("none")
  await expect(choice(page, "/data/e2e/alpha/inner/deep").locator("option:checked")).toHaveText("上の directory に従う (写さない)")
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
  await expect(page.getByText("ポリシーの名前 daily が重なっています")).toHaveCount(1)
  await policyNames(page).nth(1).fill("weekly")
  await expect(saveButton(page)).toBeEnabled()

  await choose(page, "/data/e2e/alpha", "daily")
  await expect(saveButton(page)).toBeDisabled()
  await expect(page.getByText("daily: directory を写すポリシーは、保存先を選んでください。")).toHaveCount(1)
  await field(page, "daily の保存先").selectOption("e2e-one")
  await expect(saveButton(page)).toBeEnabled()

  for (const wrong of ["0", "32"]) {
    await field(page, "monthly の写す間隔の日数").fill(wrong)
    await expect(saveButton(page)).toBeDisabled()
    await expect(page.getByText("monthly: 写す間隔は、1 日から 31 日までの日数で入力してください。")).toHaveCount(1)
    await field(page, "monthly の写す間隔の日数").fill("31")
    await expect(saveButton(page)).toBeEnabled()
  }
})

test("a saved plan goes to the setup screen and comes back with the same values and who saved", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await field(page, "weekly の保存先").selectOption("e2e-two")
  await field(page, "daily の起動する時刻").fill("03:40")
  await field(page, "daily の残す snapshot の数").fill("14")
  await field(page, "weekly の起動する曜日").selectOption({ label: "水曜" })
  await choose(page, "/data/e2e/alpha", "daily")
  await choose(page, "/data/e2e/beta", "weekly")
  await opener(page, "/data/e2e/alpha").click()
  await choice(page, "/data/e2e/alpha/inner").selectOption("none")
  await save(page, id)

  await openPlan(page, id)
  await expect(field(page, "daily の保存先")).toHaveValue("e2e-one")
  await expect(field(page, "weekly の保存先")).toHaveValue("e2e-two")
  await expect(field(page, "monthly の保存先")).toHaveValue("")
  await expect(field(page, "daily の起動する時刻")).toHaveValue("03:40")
  await expect(field(page, "daily の残す snapshot の数")).toHaveValue("14")
  await expect(field(page, "weekly の起動する曜日")).toHaveValue("3")
  await expect(choice(page, "/data/e2e/alpha").locator("option:checked")).toContainText("daily")
  await expect(choice(page, "/data/e2e/beta").locator("option:checked")).toContainText("weekly")
  // The screen opens down to the choices.
  await expect(choice(page, "/data/e2e/alpha/inner").locator("option:checked")).toHaveText("写さない")
  await expect(page.getByText("最後に保存:")).toContainText("e2e-owner-a")
  await expect(page.getByText("保存していない変更があります")).toHaveCount(0)
})

test("a save from a screen opened before another owner saved is refused, also the second time", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page: a, id } = await planPage(browser, baseURL, tree())
  await tab(a, "設定").click()
  await a.getByLabel("足す人の DDBJ account の名前").fill(OWNER_B.accountName)
  await a.getByRole("button", { name: "担当者に足す" }).click()
  await expect(a.getByRole("status")).toContainText("担当者に足しました")
  const b = await signedIn(browser, OWNER_B, baseURL)
  await b.goto("/")
  await openPlan(b, id)
  await openPlan(a, id)

  await field(a, "daily の残す snapshot の数").fill("11")
  await save(a, id)

  await field(b, "daily の残す snapshot の数").fill("22")
  await saveButton(b).click()
  await expect(b.getByRole("alert")).toContainText("別の担当者が、先に保存しています。")
  expect(new URL(b.url()).pathname).toBe(`/services/${id}/plan`)
  // What B typed is still there, and pressing again does not write over what A saved.
  await expect(field(b, "daily の残す snapshot の数")).toHaveValue("22")
  await saveButton(b).click()
  await expect(b.getByRole("alert")).toContainText("別の担当者が、先に保存しています。")
  expect(new URL(b.url()).pathname).toBe(`/services/${id}/plan`)

  await openPlan(a, id)
  await expect(field(a, "daily の残す snapshot の数")).toHaveValue("11")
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
  await expect(field(page, "daily の保存先").locator("option:checked")).toHaveText("e2e の保存先 1 (新しく選べない)")
  await expect(field(page, "weekly の保存先").locator("option[value='e2e-one']")).toHaveCount(0)
  await page.getByRole("button", { name: "ポリシーを足す" }).click()
  await expect(field(page, "policy の保存先")).toBeVisible()
  await expect(field(page, "policy の保存先").locator("option[value='e2e-one']")).toHaveCount(0)
  // The policy keeps it, and the plan with it can still be saved.
  await field(page, "daily の残す snapshot の数").fill("31")
  await save(page, id)
})

async function removeScan(page: Page, host: string, root: string): Promise<void> {
  await page.getByRole("table", { name: "届いた scan の結果" }).getByRole("row").filter({ hasText: root }).getByRole("button", { name: "消す" }).click()
  await page.getByRole("dialog", { name: `${host} の ${root} の scan の結果を消しますか` }).getByRole("button", { name: "消す" }).click()
  await expect(page.getByRole("status")).toContainText("scan の結果を消しました。")
}

test("removing the scan result of a saved plan lists its choices as unknown directories and keeps unsaved changes", async ({ browser, baseURL }) => {
  await seedDestinations()
  const { page, id } = await planPage(browser, baseURL, tree())
  await field(page, "daily の保存先").selectOption("e2e-one")
  await choose(page, "/data/e2e/alpha", "daily")
  await choose(page, "/data/e2e/beta", "daily")
  await save(page, id)
  await openPlan(page, id)
  await field(page, "daily の残す snapshot の数").fill("9")

  await removeScan(page, "e2e-host", "/data/e2e")
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "scan の結果に無い directory" })).toBeVisible()
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  await expect(choice(page, "/data/e2e/beta")).toBeVisible()
  await expect(field(page, "daily の残す snapshot の数")).toHaveValue("9")
  await expect(page.getByText("保存していない変更があります")).toBeVisible()

  const row = page.getByRole("listitem").filter({ has: choice(page, "/data/e2e/beta") })
  await row.getByRole("button", { name: "選択を外す" }).click()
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
  await field(page, "daily の残す snapshot の数").fill("9")
  await choose(page, "/data/e2e/alpha", "daily")

  await removeScan(page, "e2e-host", "/data/e2e")
  await expect(page.locator("ul[aria-label$=' の directory']")).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "scan の結果に無い directory" })).toBeVisible()
  await expect(choice(page, "/data/e2e/alpha")).toBeVisible()
  await expect(field(page, "daily の残す snapshot の数")).toHaveValue("9")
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

async function pickFile(page: Page, content: Buffer): Promise<void> {
  await page.getByLabel("scan の結果のファイル").setInputFiles({ name: "scan.jsonl.gz", mimeType: "application/gzip", buffer: content })
}

/** The message of the form. The blocks of commands on the screen have live regions of their own, which are empty. */
const sent = (page: Page): Locator => page.getByRole("status").filter({ hasText: "保存" })

const sendButton = (page: Page): Locator => page.getByRole("button", { name: "送る", exact: true })

test("a scan result file sent from the setup screen is listed, and sending it again is no error", async ({ browser, baseURL }) => {
  const { page, id } = await setupPage(browser, baseURL)
  await expect(sendButton(page)).toBeDisabled()
  await pickFile(page, gzipSync(`${tree("e2e-file-host", "/data/from-file").join("\n")}\n`))
  await sendButton(page).click()

  await expect(sent(page)).toContainText("scan の結果を保存しました。")
  const table = page.getByRole("table", { name: "届いた scan の結果" })
  await expect(table.getByRole("row").filter({ hasText: "/data/from-file" })).toContainText("e2e-file-host")

  await sendButton(page).click()
  await expect(sent(page)).toContainText("すでに保存されています")
  await expect(page.getByRole("alert")).toHaveCount(0)
  await expect(table.getByRole("row")).toHaveCount(2)

  await sent(page).getByRole("link", { name: "ポリシーの調整" }).click()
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
  await page.reload()
  await expect(page.getByText("scan の結果は、まだ届いていません。")).toBeVisible()
})

test("the refusal of a wrong file is in Japanese only", async ({ browser, baseURL }) => {
  const { page } = await setupPage(browser, baseURL)
  await pickFile(page, Buffer.from("this is not a scan result"))
  await sendButton(page).click()

  await expect(page.getByRole("alert")).toContainText("scan の結果のファイルとして読めませんでした")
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
  await page.getByRole("table", { name: "届いた scan の結果" }).getByRole("button", { name: "消す" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "やめる" }).click()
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
  await expect(option("e2e-host-b の /data/b", "daily")).toContainText("e2e-host-a のポリシー")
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
