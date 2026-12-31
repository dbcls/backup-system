import { randomUUID } from "node:crypto"

import { type Browser, expect, type Page, test } from "@playwright/test"

import { getDb } from "~/db/client.server"
import { createDestination } from "~/destinations/destinations.server"
import { createService } from "~/services/services.server"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, OWNER_B, removeEverythingOfTheTests, signIn } from "./_people"
import { openRegistration, register, serviceIdOf, shownConfig, tab } from "./_screens"

test.beforeEach(async () => {
  await removeEverythingOfTheTests()
})

test.afterAll(async () => {
  await removeEverythingOfTheTests()
  await closeDatabase()
})

test("somebody who is not signed in sees the front page and is sent to sign in from a page of a service", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("link", { name: "DDBJ account でログイン" })).toBeVisible()

  // Keycloak is not followed: the browser of this container does not reach it.
  const nowhere = `/services/${randomUUID()}`
  const response = await page.request.get(nowhere, { maxRedirects: 0 })
  expect(response.status()).toBe(302)
  expect(response.headers().location).toBe(`/auth/login?redirect=${encodeURIComponent(nowhere)}`)
})

test("an owner registers a service, gets its first configuration file, and adds another owner", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  const context = await browser.newContext()
  await signIn(context, OWNER_A, address)
  const page = await context.newPage()

  await page.goto("/")
  // The circle in the header says who is signed in, and Escape closes what it opened.
  const account = page.getByLabel("アカウント: e2e-owner-a")
  const signOut = page.getByRole("button", { name: "ログアウト" })
  await expect(signOut).toBeHidden()
  await account.click()
  await expect(page.getByText("E2E Owner A")).toBeVisible()
  await expect(signOut).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(signOut).toBeHidden()
  await expect(page.getByRole("heading", { name: "最初のサービスを登録しましょう" })).toBeVisible()
  // A service is registered in a dialog of the list, which has no address of its own.
  expect((await page.request.get("/services/new")).status()).toBe(404)

  // Registering goes on to the steps that put zuke on a host.
  const registration = await openRegistration(page)
  await registration.getByLabel("サービス名").fill("e2e のサービス")
  await registration.getByRole("button", { name: "登録", exact: true }).click()

  await expect(page.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  await expect(tab(page, "導入")).toHaveAttribute("aria-current", "page")
  const id = serviceIdOf(page)
  const config = await shownConfig(page)
  expect(config.service).toStrictEqual({ id, label: "e2e のサービス" })
  expect(config.server.url).toBe(address)
  expect(config.server.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

  // The file to put on a host is the configuration that the screen shows.
  const download = page.waitForEvent("download")
  await page.getByRole("link", { name: "zuke.json をダウンロード" }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe("zuke.json")
  const stream = await file.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toStrictEqual(config)

  // The dialog says what a new token does, and leaving it changes nothing.
  await tab(page, "設定").click()
  await expect(page.getByText(`サービス ID: ${id}`)).toBeVisible()
  await page.getByRole("button", { name: "token を再発行" }).click()
  const dialog = page.getByRole("dialog", { name: "token を再発行しますか" })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: "キャンセル" }).click()
  await expect(dialog).toBeHidden()
  await tab(page, "導入").click()
  expect((await shownConfig(page)).server.token).toBe(config.server.token)

  // A new token replaces the one on the screen.
  await tab(page, "設定").click()
  await page.getByRole("button", { name: "token を再発行" }).click()
  await dialog.getByRole("button", { name: "再発行" }).click()
  await expect(page.getByRole("status")).toContainText("token を再発行しました")
  await tab(page, "導入").click()
  const reissued = await shownConfig(page)
  expect(reissued.server.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(reissued.server.token).not.toBe(config.server.token)

  // The other person does not see the service until an owner adds them.
  const otherContext = await browser.newContext()
  await signIn(otherContext, OWNER_B, address)
  const other = await otherContext.newPage()
  expect((await other.goto(`/services/${id}`))?.status()).toBe(404)

  await tab(page, "設定").click()
  await page.getByLabel("追加する DDBJ account").fill("E2E-Owner-B")
  await page.getByRole("button", { name: "担当者を追加" }).click()
  await expect(page.getByRole("status")).toContainText("e2e-owner-b を担当者に追加しました")
  await expect(page.getByLabel("追加する DDBJ account")).toHaveValue("")

  await other.goto("/")
  await other.getByRole("link", { name: "e2e のサービス" }).click()
  await expect(other.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  await tab(other, "導入").click()
  await expect(other.getByTestId("first-config")).toContainText(reissued.server.token)

  await context.close()
  await otherContext.close()
})

test("an owner gives a service another name, and a refused name is said at the box", async ({ browser, baseURL }) => {
  const context = await browser.newContext()
  await signIn(context, OWNER_A, baseURL ?? "")
  const page = await context.newPage()
  await register(page, "名前を変える前")
  const id = serviceIdOf(page)

  await tab(page, "設定").click()
  await page.getByLabel("サービス名").fill("名前を変えた後")
  // The screen has another button of the same name, for the links.
  const rename = page.locator("form").filter({ has: page.getByLabel("サービス名") }).getByRole("button", { name: "保存", exact: true })
  await rename.click()

  await expect(page.getByRole("status")).toContainText("サービス名を変更しました")
  await expect(page.getByRole("heading", { name: "名前を変えた後" })).toBeVisible()
  expect(serviceIdOf(page)).toBe(id)

  // The browser itself holds back an empty name; a name of spaces reaches the server.
  await page.getByLabel("サービス名").fill("   ")
  await rename.click()
  await expect(page.getByRole("alert")).toContainText("名前は、1 文字から 100 文字まで")
  await expect(page.getByLabel("サービス名")).toHaveAttribute("aria-invalid", "true")
  await expect(page.getByRole("heading", { name: "名前を変えた後" })).toBeVisible()

  await context.close()
})

test("the runs that a host sends are on the overview, in the history, and each on a screen of its own", async ({ browser, baseURL }) => {
  const context = await browser.newContext()
  await signIn(context, OWNER_A, baseURL ?? "")
  const page = await context.newPage()
  await register(page, "結果が届くサービス")
  const id = serviceIdOf(page)
  const { token } = (await shownConfig(page)).server

  await tab(page, "概要").click()
  await expect(page.getByText("まだ実行されていません。")).toBeVisible()
  await expect(page.getByRole("link", { name: "導入の手順へ進む" })).toHaveAttribute("href", `/services/${id}/setup`)
  await expect(page.getByText("未導入")).toBeVisible()

  const base = {
    zuke_version: "0.1.0",
    host: "e2e-host",
    policy: "daily",
    config: { service: { id, label: "結果が届くサービス" }, server: { url: baseURL }, policies: [{ name: "daily", every: "1d", keep_snapshots: 30, destination: { name: "e2e-storage", type: "local", path: "/mnt/e2e" } }] },
  }
  const send = async (body: Record<string, unknown>) => {
    const answer = await page.request.put(`/api/v1/runs/${randomUUID()}`, { headers: { Authorization: `Bearer ${token}` }, data: { ...base, ...body } })
    expect(answer.status()).toBe(204)
  }
  await send({
    status: "success",
    started_at: "2026-12-23T19:00:00Z",
    finished_at: "2026-12-23T19:36:00Z",
    snapshot: "20261223T190000Z",
    after_stopped_run: false,
    changes: { new: 12, changed: 3, removed: 1, unchanged: 11_439 },
    sent: { files: 15, bytes: 15_728_640 },
    problems: { unreadable: 0, changing: 2, name_too_long: 0, missing_at_destination: 0 },
    history_added: { files: 4, bytes: 1_048_576 },
    current: { files: 11_454, bytes: 2 * 1024 ** 4 },
    history: { files: 37, bytes: 512 * 1024 ** 3 },
    snapshots: { count: 30, oldest: "20261124T190000Z", newest: "20261223T190000Z" },
  })
  await send({ status: "failure", started_at: "2026-12-24T19:00:00Z", finished_at: "2026-12-24T19:04:00Z", reason: "put current/db/dump.sql.gz: connection reset by peer" })

  // The newest ended run failed, so the service shows a failure, and the size is the one of the run before.
  await page.reload()
  await expect(page.getByRole("heading", { name: "結果が届くサービス" }).locator("..")).toContainText("失敗")
  const policies = page.getByRole("table", { name: "ポリシー", exact: true })
  const policy = policies.getByRole("row").filter({ hasText: "e2e-host" })
  await expect(policy).toContainText("e2e-host")
  await expect(policy).toContainText("失敗")
  await expect(policy).toContainText("毎日 / 30 世代")
  await expect(policy).toContainText("e2e-storage")
  await expect(policy).toContainText(/11\/25 〜 (2026\/)?12\/24/)
  // The reason of the failure is a row under the policy.
  await expect(policies.getByRole("row").nth(2)).toContainText("connection reset by peer")
  await expect(policy).toContainText("2026/12/24 04:00")
  await expect(policy).toContainText("2.50 TiB")
  await expect(page.getByRole("table", { name: "直近の実行" }).getByRole("row")).toHaveCount(3)

  await tab(page, "実行履歴").click()
  const history = page.getByRole("table", { name: "実行履歴" })
  // The reason of the failure is a row under its run.
  await expect(history.getByRole("row")).toHaveCount(4)
  await expect(history.getByRole("row").nth(1)).toContainText("失敗")
  await expect(history.getByRole("row").nth(2)).toContainText("connection reset by peer")
  await expect(history.getByRole("row").nth(3)).toContainText("36 分")

  // The history is narrowed by the result, the address says it, and it is taken back.
  await page.getByRole("group", { name: "結果" }).getByRole("checkbox", { name: /成功/ }).check()
  await expect(history.getByRole("row")).toHaveCount(2)
  await expect(history.getByRole("row").nth(1)).toContainText("36 分")
  await expect(page).toHaveURL(new RegExp(`/services/${id}/runs\\?status=success$`))
  await page.getByRole("region", { name: "絞り込み" }).getByRole("link", { name: /結果.*成功.*解除/ }).click()
  await expect(history.getByRole("row")).toHaveCount(4)
  await expect(page).toHaveURL(new RegExp(`/services/${id}/runs$`))

  // The time of a run opens the screen of the run, with what the line leaves out.
  await history.getByRole("row").nth(3).getByRole("link").first().click()
  await expect(tab(page, "実行履歴")).toHaveAttribute("aria-current", "page")
  await expect(page.getByText("20261223T190000Z")).toBeVisible()
  await expect(page.getByText("11,439 個")).toBeVisible()
  await expect(page.getByText("15.0 MiB")).toBeVisible()

  // The copy of the configuration file of the host is with the steps, and has no token.
  await tab(page, "導入").click()
  await page.getByText("zuke.json を表示").click()
  await expect(page.getByRole("region", { name: "e2e-host の現在の設定", exact: true })).toContainText("\"keep_snapshots\": 30")
  await expect(page.getByRole("region", { name: "e2e-host の現在の設定", exact: true })).not.toContainText(token)

  // The service with a problem is the first of the list.
  await register(page, "あとから登録したサービス")
  await page.goto("/")
  await expect(page.getByRole("table", { name: "Services" }).getByRole("row").nth(1)).toContainText("結果が届くサービス")
  await expect(page.getByRole("table", { name: "Services" }).getByRole("row").nth(1)).toContainText("失敗")

  await context.close()
})

test("an administrator sees a service of somebody else without its token and cannot change it", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  const ownerContext = await browser.newContext()
  await signIn(ownerContext, OWNER_A, address)
  const owner = await ownerContext.newPage()
  await register(owner, "管理者が見るサービス")
  const { token } = (await shownConfig(owner)).server

  await makeAdmin(ADMIN)
  const adminContext = await browser.newContext()
  await signIn(adminContext, ADMIN, address)
  const admin = await adminContext.newPage()
  await admin.goto("/")
  await admin.getByRole("link", { name: "管理者が見るサービス" }).click()

  // An administrator reads the service: the screens that change it are not offered.
  await expect(admin.getByRole("heading", { name: "管理者が見るサービス" })).toBeVisible()
  await expect(tab(admin, "設定")).toHaveCount(0)
  await expect(tab(admin, "ポリシー")).toHaveCount(0)
  await expect(admin.getByText("e2e-owner-a").last()).toBeVisible()
  await tab(admin, "導入").click()
  await expect(admin.getByRole("heading", { name: "ホストの現在の設定" })).toBeVisible()
  await expect(admin.getByTestId("first-config")).toHaveCount(0)
  expect(await admin.content()).not.toContain(token)
  const id = serviceIdOf(admin)
  expect((await admin.goto(`/services/${id}/settings`))?.status()).toBe(403)
  expect((await admin.goto(`/services/${id}/plan`))?.status()).toBe(403)

  // The administrator reads who registered the service; the owner does not read the record.
  await admin.goto("/")
  await admin.getByLabel("アカウント: e2e-admin").click()
  await admin.getByRole("link", { name: "Admin", exact: true }).click()
  await admin.getByRole("link", { name: "操作履歴" }).click()
  await expect(admin.getByRole("row").filter({ hasText: "サービスを登録" }).filter({ hasText: "管理者が見るサービス" })).toContainText("E2E Owner A (e2e-owner-a)")
  expect((await owner.goto("/admins/events"))?.status()).toBe(403)
  await owner.goto("/")
  await owner.getByLabel("アカウント: e2e-owner-a").click()
  await expect(owner.getByRole("button", { name: "ログアウト" })).toBeVisible()
  await expect(owner.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0)

  await ownerContext.close()
  await adminContext.close()
})

test("an administrator invites somebody with a link, and the link works once", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  await makeAdmin(ADMIN)
  const adminContext = await browser.newContext()
  await signIn(adminContext, ADMIN, address)
  const admin = await adminContext.newPage()
  await admin.goto("/admins")
  // The row of the reader says so, and offers no way to take them away.
  const own = admin.getByRole("row").filter({ hasText: "e2e-admin" })
  await expect(own).toContainText("自分")
  await expect(own.getByRole("button", { name: "外す" })).toHaveCount(0)

  await admin.getByRole("button", { name: "招待リンクを作成" }).click()
  const link = admin.getByRole("region", { name: "招待リンク" })
  await expect(link).toContainText(new RegExp(`${address}/admins/invite#[A-Za-z0-9_-]{43}`))
  const invitation = /\S*\/admins\/invite#[A-Za-z0-9_-]{43}/.exec(await link.innerText())?.[0] ?? ""

  // Somebody who is not an administrator opens the link and becomes one.
  const invitedContext = await browser.newContext()
  await signIn(invitedContext, OWNER_B, address)
  const invited = await invitedContext.newPage()
  expect((await invited.goto("/admins"))?.status()).toBe(403)
  await invited.goto(invitation)
  await invited.waitForURL("**/admins")
  await expect(invited.getByRole("row").filter({ hasText: "e2e-owner-b" })).toContainText("自分")

  // The record says who was made an administrator, by whom, and that it came through a link.
  await admin.goto("/admins/events")
  const granted = admin.getByRole("row").filter({ hasText: "管理者を追加" }).filter({ hasText: "e2e-owner-b" })
  await expect(granted).toContainText("E2E Admin (e2e-admin)")
  await expect(granted).toContainText("招待リンク")
  expect((await invited.goto("/admins/events"))?.status()).toBe(200)

  // The same link makes nobody else an administrator.
  const lateContext = await browser.newContext()
  await signIn(lateContext, OWNER_A, address)
  const late = await lateContext.newPage()
  await late.goto(invitation)
  await expect(late.getByText("この招待リンクは使用済みです。")).toBeVisible()
  expect((await late.goto("/admins"))?.status()).toBe(403)

  // An administrator takes another one away, after the dialog.
  await admin.goto("/admins")
  await admin.getByRole("row").filter({ hasText: "e2e-owner-b" }).getByRole("button", { name: "外す" }).click()
  await admin.getByRole("dialog").getByRole("button", { name: "外す" }).click()
  await expect(admin.getByRole("status")).toContainText("管理者から外しました")
  expect((await invited.goto("/admins"))?.status()).toBe(403)

  await adminContext.close()
  await invitedContext.close()
  await lateContext.close()
})

test("every screen runs under its Content-Security-Policy with nothing refused", async ({ browser, baseURL }) => {
  await makeAdmin(ADMIN)
  const context = await browser.newContext()
  await signIn(context, ADMIN, baseURL ?? "")
  const page = await context.newPage()
  const refused: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") refused.push(message.text())
  })
  page.on("pageerror", (error) => refused.push(String(error)))

  await register(page, "policy の下で動くサービス")
  const id = serviceIdOf(page)
  await createDestination(getDb(), ADMIN, {
    name: "e2e-policy",
    label: "policy の下で表示する保存先",
    place: { type: "local", path: "/mnt/e2e" },
    capacityBytes: 1024 ** 4,
    prices: { source: "manual", storageYenPerTibMonth: 0, restoreYenPerTib: 0 },
    description: "",
  })
  const screens = [
    "/",
    `/services/${id}`,
    `/services/${id}/runs`,
    `/services/${id}/plan`,
    `/services/${id}/setup`,
    `/services/${id}/settings`,
    "/destinations",
    "/destinations/new",
    "/destinations/e2e-policy",
    "/destinations/e2e-policy/edit",
    "/admins",
    "/admins/notifications",
    "/admins/events",
  ]
  for (const path of screens) {
    const response = await page.goto(path)
    const policy = response?.headers()["content-security-policy"] ?? ""
    expect(policy, path).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/]{22}=='/)
    expect(policy, path).toContain("style-src 'self';")
    expect(policy, path).toContain("frame-ancestors 'none'")
    await page.waitForLoadState("networkidle")
  }

  // The dialog of the registration opens on the list.
  await page.goto("/")
  await page.waitForLoadState("networkidle")
  await openRegistration(page)

  // The script of the screen ran: the dialog opens and the button copies.
  await page.goto(`/services/${id}/settings`)
  await page.getByRole("button", { name: "token を再発行" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  // The stylesheet and the font of the screen were loaded.
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(250, 250, 252)")
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready
    return [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family.replaceAll("\"", ""))
  })
  expect(loaded).toContain("Noto Sans JP Variable")

  // A response that is no screen has the policy with no nonce.
  const json = await page.request.get(`/services/${id}/zuke.json`)
  expect(json.headers()["content-security-policy"]).toContain("script-src 'self';")
  expect(json.headers()["content-security-policy"]).not.toContain("nonce-")

  expect(refused).toStrictEqual([])
  await context.close()
})

/** Services of OWNER_A, made without the screen. A service that is backed up and has no run is not installed. */
async function seedServices(...services: { label: string, backup?: boolean }[]): Promise<void> {
  for (const { label, backup = true } of services) await createService(getDb(), OWNER_A, { label, backup })
}

/** The list of OWNER_A, after its script has run: a control does nothing before. */
async function listOfOwner(browser: Browser, baseURL: string | undefined, path = "/"): Promise<Page> {
  const context = await browser.newContext()
  await signIn(context, OWNER_A, baseURL ?? "")
  const page = await context.newPage()
  await page.goto(path)
  await page.waitForLoadState("networkidle")
  return page
}

const pane = (page: Page) => page.getByRole("region", { name: "絞り込み" })
const stateBox = (page: Page, state: string) => page.getByRole("group", { name: "状態" }).getByRole("checkbox", { name: new RegExp(state) })
const searchBox = (page: Page) => page.getByRole("searchbox", { name: "サービス名" })
/** The names of the listed services, in the order of the rows. */
const listed = (page: Page) => page.getByRole("table", { name: "Services" }).locator("tbody tr td:first-child")
const addressOf = (page: Page) => {
  const url = new URL(page.url())
  return `${url.pathname}${url.search}`
}

const THREE = [{ label: "alpha-db" }, { label: "alpha-files", backup: false }, { label: "beta-db" }]

test("a state and a name narrow the list, the address says both, and each can be taken back", async ({ browser, baseURL }) => {
  await seedServices(...THREE)
  const page = await listOfOwner(browser, baseURL)
  await expect(listed(page)).toHaveText(["alpha-db", "beta-db", "alpha-files"])

  await stateBox(page, "未導入").check()
  await expect(listed(page)).toHaveText(["alpha-db", "beta-db"])
  await searchBox(page).fill("ALPHA")
  await searchBox(page).press("Enter")
  await expect(listed(page)).toHaveText(["alpha-db"])
  expect(addressOf(page)).toBe("/?name=ALPHA&status=not-installed")
  // The number beside a state is what the state would list with the other conditions.
  await expect(page.getByRole("group", { name: "状態" }).locator("label").filter({ hasText: "backup しない" })).toHaveText(/1$/)

  await page.reload()
  await expect(listed(page)).toHaveText(["alpha-db"])
  await expect(searchBox(page)).toHaveValue("ALPHA")
  await expect(stateBox(page, "未導入")).toBeChecked()
  await page.waitForLoadState("networkidle")

  await pane(page).getByRole("link", { name: /状態.*未導入.*解除/ }).click()
  await expect(listed(page)).toHaveText(["alpha-db", "alpha-files"])
  await expect(stateBox(page, "未導入")).not.toBeChecked()
  expect(addressOf(page)).toBe("/?name=ALPHA")

  await pane(page).getByRole("link", { name: "全て解除" }).click()
  await expect(listed(page)).toHaveCount(3)
  await expect(searchBox(page)).toHaveValue("")
  expect(addressOf(page)).toBe("/")
  await page.context().close()
})

test("two boxes pressed one after the other both apply, before the first list has come", async ({ browser, baseURL }) => {
  await seedServices(...THREE)
  const page = await listOfOwner(browser, baseURL)
  // The data of a list is held back, so that the second press comes while the first is on its way.
  await page.route(/\.data(\?|$)/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    await route.continue()
  })

  await stateBox(page, "未導入").click()
  await stateBox(page, "backup しない").click()

  await expect(page).toHaveURL(/\?status=not-installed&status=no-backup$/)
  await expect(stateBox(page, "未導入")).toBeChecked()
  await expect(stateBox(page, "backup しない")).toBeChecked()
  await expect(listed(page)).toHaveCount(3)
  await page.context().close()
})

test("the back button restores the boxes and the list", async ({ browser, baseURL }) => {
  await seedServices(...THREE)
  const page = await listOfOwner(browser, baseURL)

  await stateBox(page, "未導入").check()
  await expect(listed(page)).toHaveCount(2)
  await stateBox(page, "backup しない").check()
  await expect(listed(page)).toHaveCount(3)

  await page.goBack()
  await expect(listed(page)).toHaveCount(2)
  await expect(stateBox(page, "未導入")).toBeChecked()
  await expect(stateBox(page, "backup しない")).not.toBeChecked()
  await page.goBack()
  await expect(listed(page)).toHaveCount(3)
  await expect(stateBox(page, "未導入")).not.toBeChecked()
  expect(addressOf(page)).toBe("/")
  await page.context().close()
})

test("the list is sorted by the chosen column, and the order is turned", async ({ browser, baseURL }) => {
  await seedServices(...THREE)
  const page = await listOfOwner(browser, baseURL)

  await page.getByLabel("並び替え: 状態").click()
  await page.getByRole("link", { name: "サービス名", exact: true }).click()
  await expect(listed(page)).toHaveText(["alpha-db", "alpha-files", "beta-db"])
  expect(addressOf(page)).toBe("/?sort=name")

  await page.getByRole("link", { name: "降順に変更" }).click()
  await expect(listed(page)).toHaveText(["beta-db", "alpha-files", "alpha-db"])
  expect(addressOf(page)).toBe("/?sort=name&order=desc")
  await page.reload()
  await expect(listed(page)).toHaveText(["beta-db", "alpha-files", "alpha-db"])
  await expect(page.getByRole("link", { name: "昇順に変更" })).toBeVisible()
  await page.context().close()
})

test("a closed pane stays closed after a reload, and shows how many conditions there are", async ({ browser, baseURL }) => {
  await seedServices(...THREE)
  const page = await listOfOwner(browser, baseURL, "/?name=alpha&status=not-installed")

  await page.getByRole("button", { name: "非表示" }).click()
  await expect(pane(page)).toHaveCount(0)
  await page.reload()
  const opener = page.getByRole("button", { name: "絞り込みを表示 (2 件を適用中)" })
  await expect(opener).toBeVisible()
  await expect(opener).toHaveText("2")
  await expect(pane(page)).toHaveCount(0)
  await expect(listed(page)).toHaveText(["alpha-db"])
  // The pane changes no row, so the address does not say it.
  expect(addressOf(page)).toBe("/?name=alpha&status=not-installed")

  await page.waitForLoadState("networkidle")
  await opener.click()
  await expect(pane(page)).toBeVisible()
  await page.context().close()
})

test("the dialog of the registration is left without registering, and a name of spaces keeps it open", async ({ browser, baseURL }) => {
  await seedServices({ label: "e2e-first" })
  const page = await listOfOwner(browser, baseURL)
  const dialog = page.getByRole("dialog", { name: "サービスを登録" })

  await openRegistration(page)
  await dialog.getByLabel("サービス名").fill("登録しない")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await openRegistration(page)
  await dialog.getByRole("button", { name: "キャンセル" }).click()
  await expect(dialog).toBeHidden()

  await openRegistration(page)
  await dialog.getByLabel("サービス名").fill("   ")
  await dialog.getByRole("button", { name: "登録", exact: true }).click()
  await expect(dialog.getByText("サービス名は、1 文字から 100 文字まで")).toBeVisible()
  await expect(dialog.getByLabel("サービス名")).toHaveAttribute("aria-invalid", "true")
  await expect(dialog).toBeVisible()
  await page.reload()
  await expect(listed(page)).toHaveText(["e2e-first"])

  // A service that is not backed up goes to its overview, with nothing to put on a host.
  await page.waitForLoadState("networkidle")
  await openRegistration(page)
  await dialog.getByLabel("サービス名").fill("e2e-no-backup")
  await dialog.getByRole("checkbox", { name: /backup が要らないサービスとして登録/ }).check()
  await dialog.getByRole("button", { name: "登録", exact: true }).click()
  await page.waitForURL(/\/services\/[0-9a-f-]{36}$/)
  await expect(page.getByRole("navigation", { name: /の画面$/ }).getByRole("link")).toHaveText(["概要", "設定"])
  await page.context().close()
})

test("more services than a page holds are reached by the page links and by the page size", async ({ browser, baseURL }) => {
  const labels = Array.from({ length: 23 }, (_, n) => `e2e-${String(n + 1).padStart(2, "0")}`)
  await seedServices(...labels.map((label) => ({ label })))
  const page = await listOfOwner(browser, baseURL)
  const pages = page.getByRole("navigation", { name: "ページ" }).first()

  await expect(listed(page)).toHaveText(labels.slice(0, 20))
  await expect(page.getByText("1–20 / 23 件").first()).toBeVisible()
  await pages.getByRole("link", { name: "2", exact: true }).click()
  await expect(listed(page)).toHaveText(labels.slice(20))
  await expect(page.getByText("21–23 / 23 件").first()).toBeVisible()
  expect(addressOf(page)).toBe("/?page=2")
  await pages.getByRole("link", { name: "前のページ" }).click()
  await expect(listed(page)).toHaveCount(20)

  await page.getByLabel("表示件数: 20").click()
  await page.getByRole("link", { name: "全て", exact: true }).click()
  await expect(listed(page)).toHaveText(labels)
  await expect(page.getByRole("navigation", { name: "ページ" })).toHaveCount(0)
  expect(addressOf(page)).toBe("/?size=all")
  await page.context().close()
})
