import { reactRouter } from "@react-router/dev/vite"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    host: "0.0.0.0",
    // The published port, so that http://localhost:<port> is the same address
    // from a browser on the host and from inside the container.
    port: Number(process.env.ZUKE_SERVER_PORT ?? 5173),
    strictPort: true,
    // A request from another container names the service and not localhost:
    // `zuke` in the cli container sends its results to http://server:<port>.
    // Only the dev server checks the name; a build serves any host.
    allowedHosts: ["localhost", "server"],
  },
})
