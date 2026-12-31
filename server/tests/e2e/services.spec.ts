import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { getDb } from "~/db/client.server"
import { createDestination } from "~/destinations/destinations.server"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, OWNER_B, removeEverythingOfTheTests, signIn } from "./_people"
import { register, serviceIdOf, shownConfig, tab } from "./_screens"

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
  const response = await page.request.get("/services/new", { maxRedirects: 0 })
  expect(response.status()).toBe(302)
  expect(response.headers().location).toBe("/auth/login?redirect=%2Fservices%2Fnew")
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
  await expect(page.getByText("表示できるサービスがありません。")).toBeVisible()

  // Registering goes on to the steps that put zuke on a host.
  await page.getByRole("link", { name: "サービスを登録" }).click()
  await page.getByLabel("サービス名").fill("e2e のサービス")
  await page.getByRole("button", { name: "登録", exact: true }).click()

  await expect(page.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  await expect(tab(page, "ホストへの導入")).toHaveAttribute("aria-current", "page")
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
  await page.getByRole("button", { name: "token を再発行" }).click()
  const dialog = page.getByRole("dialog", { name: "token を再発行しますか" })
  await expect(dialog).toBeVisible()
  await dialog.getByRole("button", { name: "キャンセル" }).click()
  await expect(dialog).toBeHidden()
  await tab(page, "ホストへの導入").click()
  expect((await shownConfig(page)).server.token).toBe(config.server.token)

  // A new token replaces the one on the screen.
  await tab(page, "設定").click()
  await page.getByRole("button", { name: "token を再発行" }).click()
  await dialog.getByRole("button", { name: "再発行" }).click()
  await expect(page.getByRole("status")).toContainText("token を再発行しました")
  await tab(page, "ホストへの導入").click()
  const reissued = await shownConfig(page)
  expect(reissued.server.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(reissued.server.token).not.toBe(config.server.token)

  // The other person does not see the service until an owner adds them.
  const otherContext = await browser.newContext()
  await signIn(otherContext, OWNER_B, address)
  const other = await otherContext.newPage()
  expect((await other.goto(`/services/${id}`))?.status()).toBe(404)

  await tab(page, "設定").click()
  await page.getByLabel("追加する人の DDBJ account").fill("E2E-Owner-B")
  await page.getByRole("button", { name: "担当者を追加" }).click()
  await expect(page.getByRole("status")).toContainText("e2e-owner-b を担当者に追加しました")
  await expect(page.getByLabel("追加する人の DDBJ account")).toHaveValue("")

  await other.goto("/")
  await other.getByRole("link", { name: "e2e のサービス" }).click()
  await expect(other.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  await tab(other, "ホストへの導入").click()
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
  await page.getByLabel("サービスの名前").fill("名前を変えた後")
  await page.getByRole("button", { name: "名前を変更" }).click()

  await expect(page.getByRole("status")).toContainText("名前を変えました")
  await expect(page.getByRole("heading", { name: "名前を変えた後" })).toBeVisible()
  expect(serviceIdOf(page)).toBe(id)

  // The browser itself holds back an empty name; a name of spaces reaches the server.
  await page.getByLabel("サービスの名前").fill("   ")
  await page.getByRole("button", { name: "名前を変更" }).click()
  await expect(page.getByRole("alert")).toContainText("名前は、1 文字から 100 文字まで")
  await expect(page.getByLabel("サービスの名前")).toHaveAttribute("aria-invalid", "true")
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
  await expect(page.getByText("実行の結果は、まだ届いていません。").first()).toBeVisible()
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
  const policy = page.getByRole("table", { name: "ポリシーごとの状況" }).getByRole("row").filter({ hasText: "daily" })
  await expect(policy).toContainText("e2e-host")
  await expect(policy).toContainText("1 日")
  await expect(policy).toContainText("30 個 (30 日)")
  await expect(policy).toContainText("e2e-storage")
  await expect(policy).toContainText("connection reset by peer")
  await expect(policy).toContainText("2026/12/24 04:00")
  await expect(policy).toContainText("2.50 TiB")
  await expect(page.getByRole("table", { name: "直近の実行" }).getByRole("row")).toHaveCount(3)

  await tab(page, "実行の履歴").click()
  const history = page.getByRole("table", { name: "実行の履歴" })
  await expect(history.getByRole("row")).toHaveCount(3)
  await expect(history.getByRole("row").nth(1)).toContainText("失敗")
  await expect(history.getByRole("row").nth(2)).toContainText("36 分")

  // The time of a run opens the screen of the run, with what the line leaves out.
  await history.getByRole("row").nth(2).getByRole("link").click()
  await expect(tab(page, "実行の履歴")).toHaveAttribute("aria-current", "page")
  await expect(page.getByText("20261223T190000Z")).toBeVisible()
  await expect(page.getByText("11,439 個")).toBeVisible()
  await expect(page.getByText("15.0 MiB")).toBeVisible()

  // The copy of the configuration file of the host is with the steps, and has no token.
  await tab(page, "ホストへの導入").click()
  await expect(page.getByRole("region", { name: "e2e-host の実行の設定の写し" })).toContainText("\"keep_snapshots\": 30")
  await expect(page.getByRole("region", { name: "e2e-host の実行の設定の写し" })).not.toContainText(token)

  // The service with a problem is the first of the list.
  await register(page, "あとから登録したサービス")
  await page.goto("/")
  await expect(page.getByRole("table", { name: "サービスの一覧" }).getByRole("row").nth(1)).toContainText("結果が届くサービス")
  await expect(page.getByRole("table", { name: "サービスの一覧" }).getByRole("row").nth(1)).toContainText("失敗")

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
  await expect(tab(admin, "ポリシーの調整")).toHaveCount(0)
  await expect(admin.getByText("e2e-owner-a").last()).toBeVisible()
  await tab(admin, "ホストへの導入").click()
  await expect(admin.getByRole("heading", { name: "ホストから届いた実行の設定の写し" })).toBeVisible()
  await expect(admin.getByTestId("first-config")).toHaveCount(0)
  expect(await admin.content()).not.toContain(token)
  const id = serviceIdOf(admin)
  expect((await admin.goto(`/services/${id}/settings`))?.status()).toBe(403)
  expect((await admin.goto(`/services/${id}/plan`))?.status()).toBe(403)

  // The administrator reads who registered the service; the owner does not read the record.
  await admin.goto("/")
  await admin.getByRole("link", { name: "管理者", exact: true }).click()
  await admin.getByRole("link", { name: "操作の記録" }).click()
  await expect(admin.getByRole("row").filter({ hasText: "サービスを登録" }).filter({ hasText: "管理者が見るサービス" })).toContainText("E2E Owner A (e2e-owner-a)")
  expect((await owner.goto("/admins/events"))?.status()).toBe(403)
  await owner.goto("/")
  await expect(owner.getByRole("link", { name: "管理者", exact: true })).toHaveCount(0)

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
  await expect(admin.getByRole("cell", { name: "e2e-admin", exact: true })).toBeVisible()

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
  await expect(invited.getByRole("cell", { name: "e2e-owner-b", exact: true })).toBeVisible()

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
    "/services/new",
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
