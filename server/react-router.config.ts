import type { Config } from "@react-router/dev/config"

export default {
  ssr: true,
  // React Router refuses an action whose `Origin` differs from the whole
  // origin of the request, scheme included. The scheme that the Zuke server
  // sees is the plain http of the proxy in front of it and not the https that
  // the browser used, so every action from the site itself would be refused.
  // Every host is allowed here, and the root middleware (`app/auth/csrf.ts`)
  // is what refuses a write from another host, comparing hosts only.
  allowedActionOrigins: ["**"],
  // A page reads the whole list of routes when it opens. With the default
  // setting, a page asks for a route when the reader goes to it. After an
  // update, the server answers that the build of the page is not its own, and
  // React Router opens the destination as a new document.
  routeDiscovery: { mode: "initial" },
} satisfies Config
