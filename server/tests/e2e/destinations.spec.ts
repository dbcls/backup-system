import { randomUUID } from "node:crypto"

import { expect, test } from "@playwright/test"

import { getDb } from "~/db/client.server"
import { createDestination } from "~/destinations/destinations.server"

import { ADMIN, closeDatabase, makeAdmin, OWNER_A, OWNER_B, removeEverythingOfTheTests, signIn } from "./_people"
import { register, sendRun, serviceIdOf, shownConfig, tab } from "./_screens"

const TIB = 1024 ** 4

test.beforeEach(async () => {
  await removeEverythingOfTheTests()
})

test.afterAll(async () => {
  await removeEverythingOfTheTests()
  await closeDatabase()
})

test("an administrator registers a destination, changes it, closes it to new policies, and deletes it", async ({ browser, baseURL }) => {
  await makeAdmin(ADMIN)
  const context = await browser.newContext()
  await signIn(context, ADMIN, baseURL ?? "")
  const page = await context.newPage()

  await page.goto("/")
  await page.getByRole("navigation", { name: "メイン" }).getByRole("link", { name: "Destinations" }).click()
  await page.getByRole("link", { name: "保存先を登録" }).click()

  // The fields of the place follow the type that is chosen.
  await expect(page.getByLabel("endpoint")).toBeVisible()
  await page.getByRole("radio", { name: /ssh で接続する別のホスト/ }).check()
  await expect(page.getByLabel("endpoint")).toBeHidden()
  await page.getByLabel("名前", { exact: true }).fill("e2e-remote")
  await page.getByLabel("表示名").fill("e2e の保存先")
  await page.getByLabel("host").fill("zuke-e2e")
  await page.getByLabel("path").fill("/path/to/e2e/")
  await page.getByLabel("容量 (TiB)").fill("2")
  await page.getByLabel("保存単価 (円/TiB/月)").fill("120")
  await page.getByLabel("担当者への説明").fill("鍵は、管理者に依頼してください。\n2 行目の説明です。")
  await page.getByRole("button", { name: "登録", exact: true }).click()

  // The screen of the destination shows what the configuration files will have.
  await page.waitForURL("**/destinations/e2e-remote")
  await expect(page.getByRole("heading", { name: "e2e の保存先" })).toBeVisible()
  await expect(page.getByText("zuke-e2e:/path/to/e2e/<サービス ID>/")).toBeVisible()
  await expect(page.getByText("0 B / 2.00 TiB")).toBeVisible()
  await expect(page.getByText("120 円/TiB/月")).toBeVisible()
  await expect(page.getByText("手入力")).toBeVisible()
  await expect(page.getByText("2 行目の説明です。")).toBeVisible()

  // The name and the type are not boxes of the form that changes the destination.
  await page.getByRole("link", { name: "編集", exact: true }).click()
  await page.waitForURL("**/destinations/e2e-remote/edit")
  await expect(page.getByLabel("名前", { exact: true })).toHaveCount(0)
  await expect(page.getByRole("radio", { name: /S3 互換/ })).toHaveCount(0)
  await expect(page.getByLabel("表示名")).toHaveValue("e2e の保存先")
  await expect(page.getByLabel("path")).toHaveValue("/path/to/e2e")
  await expect(page.getByLabel("容量 (TiB)")).toHaveValue("2")

  // A refused value is said at its box, and what was typed stays.
  await page.getByLabel("表示名").fill("e2e の保存先 (変更後)")
  await page.getByLabel("path").fill("relative/path")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  await expect(page.getByLabel("path")).toHaveAttribute("aria-invalid", "true")
  await expect(page.getByText("path は、「/」で始め、英数字と「.」「_」「-」を、「/」で区切って入力してください。")).toBeVisible()
  await expect(page.getByLabel("表示名")).toHaveValue("e2e の保存先 (変更後)")

  await page.getByLabel("path").fill("/path/to/e2e")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  await page.waitForURL("**/destinations/e2e-remote")
  await expect(page.getByRole("heading", { name: "e2e の保存先 (変更後)" })).toBeVisible()

  // Closed to new policies, the destination stays in the list and says so.
  await page.getByRole("button", { name: "新規選択を停止" }).click()
  await expect(page.getByRole("status")).toContainText("新規選択を停止しました。")
  await page.goto("/destinations")
  const row = page.getByRole("table", { name: "Destinations" }).getByRole("row").filter({ hasText: "e2e の保存先 (変更後)" })
  await expect(row).toContainText("新規選択停止中")
  await expect(row).toContainText("remote")
  await row.getByRole("link", { name: "e2e の保存先 (変更後)" }).click()
  await page.getByRole("button", { name: "新規選択を再開" }).click()
  await expect(page.getByRole("status")).toContainText("新規選択を再開しました。")

  // No run names it, so it can be deleted. Leaving the dialog deletes nothing.
  await page.getByRole("button", { name: "保存先を削除" }).click()
  const dialog = page.getByRole("dialog", { name: "e2e の保存先 (変更後) を削除しますか" })
  await dialog.getByRole("button", { name: "キャンセル" }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole("button", { name: "保存先を削除" }).click()
  await dialog.getByRole("button", { name: "削除", exact: true }).click()
  await page.waitForURL("**/destinations")
  await expect(page.getByText("e2e の保存先 (変更後)")).toHaveCount(0)

  // Every operation is in the record, with what was changed.
  await page.goto("/admins/events")
  const record = page.getByRole("table", { name: "操作履歴" })
  for (const operation of ["保存先を登録", "保存先を変更", "保存先の新規選択を停止", "保存先の新規選択を再開", "保存先を削除"]) {
    await expect(record.getByRole("row").filter({ has: page.getByRole("cell", { name: operation, exact: true }) }).filter({ hasText: "e2e-remote" })).toHaveCount(1)
  }
  await expect(record).toContainText("表示名: e2e の保存先 → e2e の保存先 (変更後)")

  await context.close()
})

test("the form of a destination has the fields of the chosen type, and the prices of AWS for the type s3 only", async ({ browser, baseURL }) => {
  await makeAdmin(ADMIN)
  const context = await browser.newContext()
  await signIn(context, ADMIN, baseURL ?? "")
  const page = await context.newPage()
  await page.goto("/destinations/new")

  const fromAws = page.getByRole("radio", { name: /AWS の price list から取得/ })
  await expect(page.getByLabel("bucket")).toBeVisible()
  await fromAws.check()
  await expect(page.getByLabel("保存単価 (円/TiB/月)")).toBeHidden()

  // Another type has no prices of AWS: the choice goes away, and the prices are typed again.
  await page.getByRole("radio", { name: /ホストに mount した directory/ }).check()
  await expect(page.getByLabel("bucket")).toBeHidden()
  await expect(page.getByLabel("host")).toBeHidden()
  await expect(page.getByLabel("path")).toBeVisible()
  await expect(fromAws).toBeHidden()
  // There is one way left to decide the prices, so there is no choice of it.
  await expect(page.getByRole("radio", { name: /手入力/ })).toHaveCount(0)
  await expect(page.getByLabel("保存単価 (円/TiB/月)")).toHaveValue("0")

  // A refused name is said at its box, and the rest of the form is kept.
  await page.getByLabel("名前", { exact: true }).fill("e2e.data")
  await page.getByLabel("表示名").fill("e2e の mount")
  await page.getByLabel("path").fill("/mnt/e2e")
  await page.getByRole("button", { name: "登録", exact: true }).click()
  await expect(page.getByLabel("名前", { exact: true })).toHaveAttribute("aria-invalid", "true")
  await expect(page.getByText("「new」と、「.data」で終わる名前は、使えません。")).toBeVisible()
  await expect(page.getByLabel("path")).toHaveValue("/mnt/e2e")
  await expect(page.getByRole("radio", { name: /ホストに mount した directory/ })).toBeChecked()

  await page.getByLabel("名前", { exact: true }).fill("e2e-mount")
  await page.getByRole("button", { name: "登録", exact: true }).click()
  await page.waitForURL("**/destinations/e2e-mount")
  await expect(page.getByText("ホストに mount した directory", { exact: true })).toBeVisible()
  await expect(page.getByText("local", { exact: true })).toBeVisible()
  await expect(page.getByText("/mnt/e2e/<サービス ID>/")).toBeVisible()
  await expect(page.getByText("0 B / 上限なし")).toBeVisible()
  await expect(page.getByText("手入力")).toBeVisible()

  // The name is taken now.
  await page.goto("/destinations/new")
  await page.getByRole("radio", { name: /ホストに mount した directory/ }).check()
  await page.getByLabel("名前", { exact: true }).fill("e2e-mount")
  await page.getByLabel("表示名").fill("同じ名前")
  await page.getByLabel("path").fill("/mnt/other")
  await page.getByRole("button", { name: "登録", exact: true }).click()
  await expect(page.getByText("この名前は、すでに使われています。")).toBeVisible()

  await context.close()
})

test("an owner sees the destinations and what their own services hold there, and changes nothing", async ({ browser, baseURL }) => {
  const address = baseURL ?? ""
  await makeAdmin(ADMIN)
  await createDestination(getDb(), ADMIN, {
    name: "e2e-shared",
    label: "e2e の共有の保存先",
    place: { type: "local", path: "/mnt/e2e" },
    capacityBytes: 10 * TIB,
    prices: { source: "manual", storageYenPerTibMonth: 300, restoreYenPerTib: 0 },
    description: "e2e の説明",
  })

  const contextA = await browser.newContext()
  await signIn(contextA, OWNER_A, address)
  const pageA = await contextA.newPage()
  await register(pageA, "e2e の A のサービス")
  const idA = serviceIdOf(pageA)
  await sendRun(pageA, await shownConfig(pageA), { id: randomUUID(), destination: "e2e-shared", currentBytes: 2 * TIB, historyBytes: 0 })

  const contextB = await browser.newContext()
  await signIn(contextB, OWNER_B, address)
  const pageB = await contextB.newPage()
  await register(pageB, "e2e の B のサービス")
  await sendRun(pageB, await shownConfig(pageB), { id: randomUUID(), destination: "e2e-shared", currentBytes: 3 * TIB, historyBytes: TIB })

  // The overview names the destination by what the screens call it, and leads to its screen.
  await tab(pageA, "概要").click()
  await pageA.getByRole("table", { name: "ポリシー", exact: true }).getByRole("link", { name: "e2e の共有の保存先" }).click()
  await pageA.waitForURL("**/destinations/e2e-shared")

  // An owner sees the whole use of the destination, their own service, and one number for the others.
  await expect(pageA.getByText("6.00 TiB / 10.0 TiB")).toBeVisible()
  await expect(pageA.getByText("空き 4.00 TiB")).toBeVisible()
  await expect(pageA.getByText("e2e の説明")).toBeVisible()
  const usage = pageA.getByRole("table", { name: "サービス", exact: true })
  await expect(usage.getByRole("row")).toHaveCount(3)
  await expect(usage.getByRole("row").nth(1)).toContainText("e2e の A のサービス")
  await expect(usage.getByRole("row").nth(1)).toContainText("2.00 TiB")
  await expect(usage.getByRole("row").nth(2)).toContainText("他のサービス")
  await expect(usage.getByRole("row").nth(2)).toContainText("4.00 TiB")
  await expect(pageA.getByText("e2e の B のサービス")).toHaveCount(0)
  await expect(pageA.getByRole("link", { name: "編集", exact: true })).toHaveCount(0)
  await expect(pageA.getByRole("button", { name: "新規選択を停止" })).toHaveCount(0)

  // The list has no way to register, and does not say how many services use a destination.
  await pageA.goto("/destinations")
  const list = pageA.getByRole("table", { name: "Destinations" })
  await expect(list.getByRole("row").filter({ hasText: "e2e の共有の保存先" })).toContainText("300 円/TiB/月")
  await expect(list.getByRole("columnheader", { name: "サービス数" })).toHaveCount(0)
  await expect(pageA.getByRole("link", { name: "保存先を登録" })).toHaveCount(0)
  expect((await pageA.goto("/destinations/new"))?.status()).toBe(403)
  expect((await pageA.goto("/destinations/e2e-shared/edit"))?.status()).toBe(403)
  expect((await pageA.goto("/admins/notifications"))?.status()).toBe(403)

  // An administrator sees every service, the largest first, and how many there are.
  const adminContext = await browser.newContext()
  await signIn(adminContext, ADMIN, address)
  const admin = await adminContext.newPage()
  await admin.goto("/destinations")
  await expect(admin.getByRole("table", { name: "Destinations" }).getByRole("columnheader", { name: "サービス数" })).toBeVisible()
  await admin.getByRole("link", { name: "e2e の共有の保存先" }).click()
  const all = admin.getByRole("table", { name: "サービス", exact: true })
  await expect(all.getByRole("row")).toHaveCount(3)
  await expect(all.getByRole("row").nth(1)).toContainText("e2e の B のサービス")
  await expect(all.getByRole("row").nth(2)).toContainText("e2e の A のサービス")
  // A run names the destination, so it cannot be deleted.
  await expect(admin.getByRole("button", { name: "保存先を削除" })).toBeDisabled()

  // The name of a service in the list leads to the screen of the service.
  await all.getByRole("link", { name: "e2e の A のサービス" }).click()
  await admin.waitForURL(`**/services/${idA}`)
  await contextA.close()
  await contextB.close()
  await adminContext.close()
})

test("an administrator registers a notification target and deletes it", async ({ browser, baseURL }) => {
  await makeAdmin(ADMIN)
  const context = await browser.newContext()
  await signIn(context, ADMIN, baseURL ?? "")
  const page = await context.newPage()
  const url = `https://hooks.slack.com/services/T00000000/B00000000/${randomUUID().replaceAll("-", "")}`

  await page.goto("/admins")
  await page.getByRole("navigation", { name: "Admin の画面" }).getByRole("link", { name: "通知先" }).click()
  await page.waitForURL("**/admins/notifications")

  // Only a Slack webhook is taken.
  await page.getByLabel("表示名").fill("e2e の channel")
  await page.getByLabel("Slack Webhook URL").fill("https://example.jp/services/T/B/x")
  await page.getByRole("button", { name: "登録", exact: true }).click()
  await expect(page.getByLabel("Slack Webhook URL")).toHaveAttribute("aria-invalid", "true")
  // The database of the running server can have other targets: only the one of this test is looked for.
  await expect(page.getByRole("cell", { name: "e2e の channel" })).toHaveCount(0)

  await page.getByLabel("Slack Webhook URL").fill(url)
  await page.getByRole("button", { name: "登録", exact: true }).click()
  await expect(page.getByRole("status")).toContainText("e2e の channel を登録しました。")
  const row = page.getByRole("table", { name: "通知先" }).getByRole("row").filter({ hasText: "e2e の channel" })
  await expect(row).toContainText(url)
  // The form is empty again for the next one.
  await expect(page.getByLabel("表示名")).toHaveValue("")

  await row.getByRole("button", { name: "削除", exact: true }).click()
  await page.getByRole("dialog", { name: "e2e の channel を削除しますか" }).getByRole("button", { name: "削除", exact: true }).click()
  await expect(page.getByRole("status")).toContainText("通知先を削除しました。")
  await expect(page.getByText(url)).toHaveCount(0)

  // The record has both operations, and not the address.
  await page.goto("/admins/events")
  const record = page.getByRole("table", { name: "操作履歴" })
  await expect(record.getByRole("row").filter({ hasText: "通知先を登録" }).filter({ hasText: "e2e の channel" })).toHaveCount(1)
  await expect(record.getByRole("row").filter({ hasText: "通知先を削除" }).filter({ hasText: "e2e の channel" })).toHaveCount(1)
  await expect(record).not.toContainText("hooks.slack.com")

  await context.close()
})
