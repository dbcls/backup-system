import { type RouteConfig, index, route } from "@react-router/dev/routes"

export default [
  index("routes/home.tsx"),
  route("healthz", "routes/healthz.ts"),
  route("api/v1/scans", "routes/api-v1-scans.ts"),
  route("api/v1/runs/:id", "routes/api-v1-runs.ts"),
  route("auth/login", "routes/auth-login.ts"),
  route("auth/callback", "routes/auth-callback.ts"),
  route("auth/logout", "routes/auth-logout.ts"),
  route("services/new", "routes/services-new.tsx"),
  route("services/:id", "routes/service.tsx"),
  route("services/:id/zuke.json", "routes/service-config.ts"),
  route("services/:id/plan", "routes/service-plan.tsx"),
  route("admins", "routes/admins.tsx"),
  route("admins/invite", "routes/admins-invite.tsx"),
  route("events", "routes/events.tsx"),
] satisfies RouteConfig
