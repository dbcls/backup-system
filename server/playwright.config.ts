import { defineConfig, devices } from "@playwright/test"

/**
 * The end-to-end tests drive a browser against the running Zuke server of
 * `docker compose up`. They are run in the `e2e` container of compose.yml.
 *
 * One worker: the tests write to the database of the running server, and each
 * one takes away what it made.
 */
export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: [["list"]],
  outputDir: "./test-results",
  use: {
    baseURL: process.env.ZUKE_E2E_BASE_URL ?? "http://localhost:5173",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
})
