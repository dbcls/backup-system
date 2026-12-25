import { defaultExclude, defineConfig } from "vitest/config"

/**
 * The projects split on what a test needs in order to run: `unit` is
 * everything that runs from source alone, `db` is everything that needs the
 * database of `docker compose up`, and `live` is everything that needs the
 * running Zuke server and the Keycloak of `docker compose up` as well. Which
 * one a file belongs to is in its name.
 */
export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          // Components are tested by rendering them to a string, so `.tsx`
          // tests are picked up as well.
          include: ["app/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
          exclude: [...defaultExclude, "**/*.db.test.ts", "**/*.live.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          environment: "node",
          include: ["app/**/*.db.test.ts"],
          // Holds the test database for the run, so a second run stops at once.
          globalSetup: ["./vitest.db-global-setup.ts"],
          // Points the connection at the test database and refuses to go on if
          // it reached another one.
          setupFiles: ["./vitest.db-setup.ts"],
          // The files share one database and each case empties it first, so two
          // files running at once would clear the rows of each other.
          fileParallelism: false,
        },
      },
      {
        extends: true,
        test: {
          name: "live",
          environment: "node",
          include: ["app/**/*.live.test.ts"],
          // Keycloak takes a few seconds for the first sign-in after it starts.
          testTimeout: 30_000,
        },
      },
    ],
  },
})
