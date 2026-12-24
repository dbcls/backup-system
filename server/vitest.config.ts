import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    environment: "node",
    // Components are tested by rendering them to a string, so `.tsx` tests are
    // picked up as well.
    include: ["app/**/*.test.{ts,tsx}"],
  },
})
