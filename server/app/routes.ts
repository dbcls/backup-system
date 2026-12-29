import { index, route, type RouteConfig } from "@react-router/dev/routes"

export default [
  index("routes/home.tsx"),
  route("healthz", "routes/healthz.ts"),
  route("api/v1/scans", "routes/api-v1-scans.ts"),
  route("api/v1/runs/:id", "routes/api-v1-runs.ts"),
  route("auth/login", "routes/auth-login.ts"),
  route("auth/callback", "routes/auth-callback.ts"),
  route("auth/logout", "routes/auth-logout.ts"),
  route("services/new", "routes/services-new.tsx"),
  route("services/:id", "routes/service.tsx", [
    index("routes/service-overview.tsx"),
    route("runs", "routes/service-runs.tsx"),
    route("runs/:runId", "routes/service-run.tsx"),
    route("plan", "routes/service-plan.tsx"),
    route("setup", "routes/service-setup.tsx"),
    route("settings", "routes/service-settings.tsx"),
  ]),
  route("services/:id/zuke.json", "routes/service-config.ts"),
  route("services/:id/scans", "routes/service-scans.ts"),
  route("services/:id/plan/directories", "routes/service-plan-directories.ts"),
  route("destinations", "routes/destinations.tsx"),
  route("destinations/new", "routes/destination-new.tsx"),
  route("destinations/:name", "routes/destination.tsx"),
  route("destinations/:name/edit", "routes/destination-edit.tsx"),
  route("admins", "routes/admins-frame.tsx", [
    index("routes/admins.tsx"),
    route("notifications", "routes/notifications.tsx"),
    route("events", "routes/events.tsx"),
  ]),
  route("admins/invite", "routes/admins-invite.tsx"),
  // The catalog of the look is for development only.
  ...(process.env.NODE_ENV === "production" ? [] : [route("_design", "routes/design.tsx")]),
] satisfies RouteConfig
