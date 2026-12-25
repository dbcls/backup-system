import { expect, test } from "@playwright/test"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, OWNER_B, removeEverythingOfTheTests, signIn } from "./_people"

test.beforeEach(async () => {
  await removeEverythingOfTheTests()
})

test.afterAll(async () => {
  await removeEverythingOfTheTests()
  await closeDatabase()
})

test("somebody who is not signed in sees the front page and is sent to sign in from a page of a service", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("link", { name: "DDBJ account でログインする" })).toBeVisible()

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
  await expect(page.getByText("E2E Owner A (e2e-owner-a)")).toBeVisible()
  await expect(page.getByText("表示できるサービスがありません。")).toBeVisible()

  await page.getByRole("link", { name: "サービスを登録する" }).click()
  await page.getByLabel("名前").fill("e2e のサービス")
  await page.getByRole("button", { name: "登録する" }).click()

  await expect(page.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  const id = new URL(page.url()).pathname.replace("/services/", "")
  const config = JSON.parse(await page.getByTestId("first-config").innerText()) as { service: { id: string, label: string }, server: { url: string, token: string } }
  expect(config.service).toStrictEqual({ id, label: "e2e のサービス" })
  expect(config.server.url).toBe(address)
  expect(config.server.token).toMatch(/^[A-Za-z0-9_-]{43}$/)

  // The file to put on a host is the configuration that the page shows.
  const download = page.waitForEvent("download")
  await page.getByRole("link", { name: "zuke.json をダウンロードする" }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe("zuke.json")
  const stream = await file.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toStrictEqual(config)

  // A new token replaces the one on the page.
  page.once("dialog", (dialog) => void dialog.accept())
  await page.getByRole("button", { name: "token を発行し直す" }).click()
  await expect(page.getByRole("status")).toContainText("token を発行し直しました")
  // The message of the action is on the page before the page has read the new token.
  await expect(page.getByTestId("first-config")).not.toContainText(config.server.token)
  const reissued = JSON.parse(await page.getByTestId("first-config").innerText()) as { server: { token: string } }
  expect(reissued.server.token).not.toBe(config.server.token)

  // The other person does not see the service until an owner adds them.
  const otherContext = await browser.newContext()
  await signIn(otherContext, OWNER_B, address)
  const other = await otherContext.newPage()
  expect((await other.goto(`/services/${id}`))?.status()).toBe(404)

  await page.getByLabel("足す人の DDBJ account の名前").fill("E2E-Owner-B")
  await page.getByRole("button", { name: "担当者に足す" }).click()
  await expect(page.getByRole("status")).toContainText("e2e-owner-b を担当者に足しました")

  await other.goto("/")
  await other.getByRole("link", { name: "e2e のサービス" }).click()
  await expect(other.getByRole("heading", { name: "e2e のサービス" })).toBeVisible()
  await expect(other.getByTestId("first-config")).toContainText(reissued.server.token)

  await context.close()
  await otherContext.close()
})

test("an administrator sees a service of somebody else without its token and cannot change it", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  const ownerContext = await browser.newContext()
  await signIn(ownerContext, OWNER_A, address)
  const owner = await ownerContext.newPage()
  await owner.goto("/services/new")
  await owner.getByLabel("名前").fill("管理者が見るサービス")
  await owner.getByRole("button", { name: "登録する" }).click()
  await expect(owner.getByTestId("first-config")).toBeVisible()
  const token = (JSON.parse(await owner.getByTestId("first-config").innerText()) as { server: { token: string } }).server.token

  await makeAdmin(ADMIN)
  const adminContext = await browser.newContext()
  await signIn(adminContext, ADMIN, address)
  const admin = await adminContext.newPage()
  await admin.goto("/")
  await admin.getByRole("link", { name: "管理者が見るサービス" }).click()

  await expect(admin.getByRole("heading", { name: "管理者が見るサービス" })).toBeVisible()
  await expect(admin.getByTestId("first-config")).toHaveCount(0)
  await expect(admin.getByRole("button", { name: "担当者に足す" })).toHaveCount(0)
  expect(await admin.content()).not.toContain(token)

  // The administrator reads who registered the service; the owner does not read the record.
  await admin.getByRole("link", { name: "操作の記録" }).click()
  await expect(admin.getByRole("row").filter({ hasText: "サービスを登録" }).filter({ hasText: "管理者が見るサービス" })).toContainText("E2E Owner A (e2e-owner-a)")
  expect((await owner.goto("/events"))?.status()).toBe(403)
  await expect(owner.getByRole("link", { name: "操作の記録" })).toHaveCount(0)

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
  await expect(admin.getByText("e2e-admin").first()).toBeVisible()

  await admin.getByRole("button", { name: "招待リンクを作る" }).click()
  const link = admin.getByText(new RegExp(`${address}/admins/invite#[A-Za-z0-9_-]{43}`))
  await expect(link).toBeVisible()
  const invitation = /\S*\/admins\/invite#[A-Za-z0-9_-]{43}/.exec(await link.innerText())?.[0] ?? ""

  // Somebody who is not an administrator opens the link and becomes one.
  const invitedContext = await browser.newContext()
  await signIn(invitedContext, OWNER_B, address)
  const invited = await invitedContext.newPage()
  expect((await invited.goto("/admins"))?.status()).toBe(403)
  await invited.goto(invitation)
  await invited.waitForURL("**/admins")
  await expect(invited.getByText("e2e-owner-b").first()).toBeVisible()

  // The record says who was made an administrator, by whom, and that it came through a link.
  await admin.goto("/events")
  const granted = admin.getByRole("row").filter({ hasText: "管理者を追加" }).filter({ hasText: "e2e-owner-b" })
  await expect(granted).toContainText("E2E Admin (e2e-admin)")
  await expect(granted).toContainText("招待リンク")
  expect((await invited.goto("/events"))?.status()).toBe(200)

  // The same link makes nobody else an administrator.
  const lateContext = await browser.newContext()
  await signIn(lateContext, OWNER_A, address)
  const late = await lateContext.newPage()
  await late.goto(invitation)
  await expect(late.getByText("この招待リンクは使用済みです。")).toBeVisible()
  expect((await late.goto("/admins"))?.status()).toBe(403)

  await adminContext.close()
  await invitedContext.close()
  await lateContext.close()
})
