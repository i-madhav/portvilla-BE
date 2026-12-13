# Health check and error tracking

## Status
Accepted (2026-12-02, owner: "Yes, go ahead")

Launch plan item **0.4** (`/Volumes/Seagate/portvilla/docs/plan/launch/plan.md`), roadmap row
**0d**. Owner decisions (2026-12-01): **Sentry for frontend, backend and worker**; **no uptime
monitor for now**.

## Context
Nothing tells us when Portvilla is broken. Concretely, today:
- The backend has no health route. Cloud Run's default startup probe only checks the TCP port,
  so a revision that cannot reach Mongo still takes traffic. Every backend deploy since
  2026-08-31 failed at boot, and the only signal was a red GitHub run nobody was watching.
- No error tracker anywhere. Backend 500s are lines in Cloud Logging, worker errors are lines
  in LiveKit Cloud, and frontend errors are lost in visitors' consoles.
- The frontend has **no error boundary**: a render error shows React Router's developer screen
  ("Unexpected Application Error!") to the visitor.
- `.env.example` lacks the `LIVEKIT_*` group the backend requires at boot (CLAUDE.md lists it
  as a known defect).

## Decision
1. **`GET /api/v1/health`** in a small `health` module (controller + service, no repository:
   it reads the Mongoose connection, not a collection).
   - Pings Mongo (`db.admin().ping()`) with a 2-second timeout.
   - `200 { status: "ok", mongo: "up" }` or `503 { status: "error", mongo: "down" }`.
   - Public, `@SkipThrottle()`, no secrets or versions in the body. Logs a WARN on a failed ping.
2. **Cloud Run startup probe** on that route, in `.github/workflows/deploy.yml`:
   `--startup-probe=httpGet.path=/api/v1/health,...`. A revision that cannot reach Mongo never
   receives traffic, and the deploy fails loudly instead of rolling out a broken API.
   **No liveness probe on it:** a short Mongo blip would make Cloud Run restart every healthy
   instance at once. The route stays available for an uptime monitor later.
3. **Sentry, errors only** (no performance tracing: the free tier is 5,000 errors a month).
   Every SDK is a no-op until its DSN is set, so nothing changes until the owner creates the
   Sentry projects.
   - **Backend:** `@sentry/nestjs`. `src/instrument.ts` initialises it (imported first in
     `main.ts`), `SentryModule.forRoot()` in `AppModule`, and `SentryGlobalFilter` as the global
     filter so unhandled exceptions are reported. `HttpException`s (4xx, expected refusals) are
     not reported. `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (default `NODE_ENV`).
   - **Frontend:** `@sentry/react`, initialised in `main.tsx` from `VITE_SENTRY_DSN` (the DSN is
     public by design). A root `errorElement` reports the error and shows a `StatusPage`
     ("Something went wrong", reload) instead of the developer screen.
   - **Worker:** `sentry-sdk` with its logging integration, initialised in each job process
     (from `prewarm`, because the SDK runs one job per process) and in the parent. ERROR logs and
     uncaught exceptions are reported. `SENTRY_DSN`, `SENTRY_ENVIRONMENT`.
   - **Privacy:** `sendDefaultPii: false` everywhere, so no IPs, cookies or request bodies.
     Visitor speech and transcripts are never logged at ERROR, so they never reach Sentry.
4. **`.env.example`** (backend) gains the `LIVEKIT_*` group and `SENTRY_*`; the frontend and
   worker templates gain their `SENTRY_*` keys.

## Alternatives Considered
| Option | Pros | Cons |
|--------|------|------|
| Hand-written health route (chosen) | No dependency; does exactly one check | We write the timeout ourselves (a few lines) |
| `@nestjs/terminus` | Standard health indicators | A dependency for one Mongo ping |
| Liveness probe on `/health` | Restarts a wedged instance | Restarts every instance on a Mongo blip, which turns a database hiccup into an outage |
| Google Cloud Error Reporting for the backend | No account | Splits errors across two tools; the owner chose Sentry for all three |
| Sentry with performance tracing | Latency data | Uses the free quota fast; not needed to know when it is broken |

## Consequences
- The **owner** creates a free Sentry account with three projects (frontend React, backend
  Node, worker Python) and puts the DSNs in: Secret Manager `SENTRY_DSN` (backend), Vercel
  `VITE_SENTRY_DSN` (frontend, then redeploy), the agent's `SECRET_LIST` `SENTRY_DSN` (worker).
- The startup probe needs Mongo reachable at boot, which it already does in practice.
- Verification locally without the owner's account: point each DSN at a local HTTP catcher
  (`http://key@localhost:9999/1`) and check that an event arrives; stop Mongo and see `/health`
  answer 503. The plan's done-when (an FE exception in the tracker) is checked again with real
  DSNs after the owner creates them.
- Uptime monitor: not now (owner, 2026-12-01). `/health` is ready for one.
