# Relay: Webhook Relay & Replay Engine

**Never lose a webhook again.** Relay sits between third-party providers (Stripe, GitHub, Shopify and others) and your services. It verifies every signature, stores the exact raw payload, and fans each event out to any number of destinations. Failed deliveries retry with exponential backoff, and anything that still fails lands in a dead-letter queue where you can fix and replay it with one click.

### 🔴 Live demo: **https://web-production-f8878b55.up.railway.app**
Create an account to explore it read-only: new sign-ups join as viewers. The demo workspace is seeded with three providers and 24 hours of delivery history, including retries and dead letters. It's hosted on Railway: the API, worker, PostgreSQL and Redis are each separate services.

![CI](https://github.com/bhuvanbhuvvi01-ship-it/webhook-relay-replay-engine/actions/workflows/ci.yml/badge.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Drizzle](https://img.shields.io/badge/Drizzle_ORM-0.45-C5F74F?logo=drizzle&logoColor=black)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)

![Relay overview dashboard](docs/screenshots/overview.png)

---

## Why it exists

Webhooks are fire-and-forget. If your service is deploying, rate-limited or briefly down when Stripe calls, the event is gone, or you spend an afternoon digging through provider dashboards to re-send it. Relay makes webhook intake **durable, observable and replayable**:

| Problem | How Relay solves it |
| --- | --- |
| Spoofed or replayed requests | HMAC-SHA256 verification with constant-time comparison and a 5-minute timestamp tolerance |
| Downstream outage loses events | Every event is persisted *before* it is acknowledged, then delivered asynchronously |
| Retry storms / thundering herd | Exponential backoff with jitter (10s → 20s → 40s … capped at 1h) |
| Permanent failures retried forever | 4xx responses (except 408/425/429) dead-letter immediately; attempts are capped per destination |
| "What exactly did they send us?" | Raw body and headers stored byte-for-byte; per-attempt status, latency and response body |
| Fixing a bug means asking the provider to resend | One-click replay to all or selected destinations, bulk replay, and DLQ retry |
| Provider sends the same event twice | `Idempotency-Key` deduplication enforced by a unique index |

## Features

- **Sources:** one ingest URL and signing secret per provider. Supports a custom signature header, secret rotation, and pausing.
- **Signature verification:** Stripe-style `t=<ts>,v1=<hmac>` with replay-window enforcement and multiple `v1` values during secret rotation, plus GitHub-style `sha256=<hex>`.
- **Fan-out delivery:** each event goes to every active destination. Outbound requests are signed with the destination's own secret (`x-relay-signature`) and carry `x-relay-event-id`, `x-relay-delivery-id` and `x-relay-attempt`.
- **Reliable worker:**
  - Atomic Redis sorted-set scheduling (Lua `ZRANGEBYSCORE` + `ZREM`).
  - Row-level `PENDING → IN_FLIGHT` claims, so no delivery is ever processed twice.
  - Graceful shutdown that drains in-flight work.
  - Crash-recovery sweep that re-queues lost or stuck deliveries. PostgreSQL is the source of truth, so Redis can be flushed without losing anything.
- **Dead-letter queue:** see every exhausted delivery with its last error and retry it in place.
- **One-click replay:** replay to all destinations, a single destination, or many events at once. Replays create new deliveries, so history is never overwritten.
- **SSRF protection:** destinations must be http(s) and are rejected if they resolve to loopback, private, link-local, CGNAT or cloud-metadata addresses. The check runs again on every attempt to defeat DNS rebinding.
- **Live dashboard:**
  - 24-hour throughput chart.
  - Success rate, latency, queue depth and DLQ size.
  - Event explorer with search, filters and pagination.
  - Per-attempt timelines that refresh automatically.
- **Auth & RBAC:**
  - JWT in an httpOnly `SameSite=Lax` cookie, with Bearer tokens also accepted.
  - Three roles: `ADMIN`, `DEVELOPER` and `VIEWER`. Viewers never see secrets.
  - The first user bootstraps as admin, and the last admin can't be demoted.
- **Hardening:**
  - Zod validation on every input.
  - Redis-backed rate limiting: per client on the API, per source on ingest, and stricter limits on login and registration.
  - Structured JSON errors and logs, with credentials redacted from both.
  - bcrypt (cost 12) password hashing with timing-safe login.
  - Security headers and non-root containers.
- **UI:** responsive and minimal, with dark, light and system themes, loading skeletons, empty and error states, and toast notifications.

| Event detail with retry timeline | Source configuration |
| --- | --- |
| ![Event detail](docs/screenshots/event-detail.png) | ![Source detail](docs/screenshots/source-detail.png) |

## Architecture

```mermaid
flowchart LR
    subgraph Providers
        P1[Stripe]
        P2[GitHub]
        P3[Shopify]
    end

    subgraph Relay
        direction LR
        ING["Ingest API<br/>POST /in/:slug<br/>(Fastify)"]
        API["Management API<br/>/api/*<br/>JWT + RBAC"]
        W["Delivery worker<br/>backoff · DLQ · recovery"]
        WEB["Next.js dashboard<br/>(same-origin /api proxy)"]
        PG[("PostgreSQL<br/>events · deliveries · attempts")]
        RD[("Redis<br/>schedule ZSET · rate limits")]
    end

    subgraph Destinations
        D1[Billing service]
        D2[Analytics]
        D3[Slack notifier]
    end

    P1 & P2 & P3 -->|signed POST| ING
    ING -->|1. verify HMAC, dedupe| ING
    ING -->|2. event + deliveries, one txn| PG
    ING -->|3. schedule| RD
    RD -->|claim due ids| W
    W -->|PENDING → IN_FLIGHT| PG
    W -->|signed POST| D1 & D2 & D3
    W -->|attempt result, next retry| PG
    W -->|re-schedule with backoff| RD
    User((Engineer)) --> WEB --> API --> PG
    API -->|replay / retry| RD
```

**Delivery lifecycle**

```mermaid
stateDiagram-v2
    [*] --> PENDING: event received / replay / DLQ retry
    PENDING --> IN_FLIGHT: worker claims (row-level, exactly once)
    IN_FLIGHT --> SUCCEEDED: 2xx
    IN_FLIGHT --> PENDING: retryable error, backoff
    IN_FLIGHT --> DEAD: permanent 4xx or attempts exhausted
    IN_FLIGHT --> PENDING: worker crash recovered after 5 min
    DEAD --> PENDING: retry from DLQ
    SUCCEEDED --> [*]
```

### Design decisions

- **PostgreSQL is the source of truth; Redis is only a scheduler.** The ingest transaction writes the event and its deliveries atomically before returning `202`. If Redis loses data, the worker's recovery sweep re-queues every due `PENDING` delivery.
- **Exactly-once processing per attempt.** Several workers may pop the same id, for example after a recovery sweep, but only one wins the `UPDATE … WHERE status = 'PENDING' RETURNING` claim. The others skip it. This is covered by a concurrency test.
- **Raw body preservation.** The ingest route swaps Fastify's JSON parser for a raw string parser, because signatures are computed over exact bytes and re-serialising JSON would break them.
- **Same-origin proxy.** The Next.js route handler `/api/[...path]` forwards to the API at request time (`API_INTERNAL_URL`). Sessions stay in an httpOnly cookie, no token is exposed to JavaScript, and one web image works in any environment.
- **Replays never mutate history.** A replay inserts new `deliveries` rows flagged `isReplay`. The event's aggregate status is derived from the latest delivery per destination.

## Tech stack

| Layer | Choice |
| --- | --- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, next-themes, sonner, lucide-react |
| API | Node.js 22, Fastify 5, Zod 4, @fastify/jwt, @fastify/rate-limit, @fastify/cookie |
| Data | PostgreSQL 16 with Drizzle ORM and SQL migrations; Redis 7 via ioredis |
| Testing | Vitest. 46 tests: unit tests, API integration tests against real Postgres + Redis, and worker tests against a live HTTP server |
| Delivery | Multi-stage Dockerfiles, Docker Compose, GitHub Actions (lint → typecheck → test → build → Docker images) |

## Quickstart

### Option A: Docker Compose (one command)

Requires Docker.

```bash
git clone https://github.com/bhuvanbhuvvi01-ship-it/webhook-relay-replay-engine.git
cd webhook-relay-replay-engine
cp .env.example .env
# Edit .env: set JWT_SECRET (openssl rand -hex 32) and POSTGRES_PASSWORD

docker compose up --build -d
docker compose --profile seed run --rm seed   # optional: demo users + 24h of history
```

| Service | URL |
| --- | --- |
| Dashboard | http://localhost:3000 |
| API / ingest | http://localhost:4000 |
| Demo receiver | http://localhost:4100 |

After seeding, sign in as `admin@relay.dev`, `dev@relay.dev` or `viewer@relay.dev` using the `SEED_PASSWORD` from your `.env`.

### Option B: Run locally

Requires Node.js 22+, PostgreSQL 16 and Redis 7 (for example `docker compose up -d postgres redis`).

```bash
npm install
cp .env.example .env            # point DATABASE_URL / REDIS_URL at your instances
npm run db:migrate
npm run seed                    # optional demo data

# in separate terminals
npm run dev:api                 # http://localhost:4000
npm run dev:worker
npm run dev:receiver            # demo destination on :4100
npm run dev:web                 # http://localhost:3000
```

### Send your first webhook

Open a source in the dashboard, copy its signing secret, then:

```bash
npm run send-webhook stripe-payments whsec_your_secret
# → 202 {"id":"evt_…","deliveries":2}
```

Or click **Send test event** on any source. The event shows up on the Events page with live delivery attempts.

## Testing & quality

```bash
npm run lint        # ESLint (typescript-eslint + next/core-web-vitals)
npm run typecheck   # tsc --noEmit across both apps
npm test            # Vitest (needs Postgres + Redis; uses TEST_DATABASE_URL / TEST_REDIS_URL)
npm run build       # API tsc build + Next.js production build
```

The API suites cover:

- Signature edge cases: tampering, wrong secret, stale timestamp, rotation, malformed headers.
- Backoff math and SSRF address classification.
- Auth: registration, login, cookie sessions and forged tokens.
- RBAC and secret masking.
- Ingest: signature verification, idempotency and per-source rate limiting.
- Filtering, pagination and replay.
- The worker end to end: signed delivery, retry then success, dead-lettering, DLQ retry, permanent 4xx failures, concurrent-claim safety and crash recovery.

CI runs all of this against real PostgreSQL and Redis service containers, then builds both Docker images.

## API reference

Every management route is under `/api`. Authenticate with the session cookie or `Authorization: Bearer <token>`. Errors share one shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [{ "path": "slug", "message": "…" }] } }
```

| Method | Path | Min. role | Description |
| --- | --- | --- | --- |
| `POST` | `/in/:slug` | public (HMAC) | Ingest a webhook. `202 {id, deliveries}`; `200 {duplicate:true}` on a repeated `Idempotency-Key`; `401` on a bad signature; `429` when rate limited |
| `GET` | `/health` | public | Liveness: checks PostgreSQL and Redis |
| `POST` | `/api/auth/register` | public | Create an account (first user becomes `ADMIN`, later ones `VIEWER`) |
| `POST` | `/api/auth/login` | public | Returns `{token, user}` and sets the session cookie |
| `POST` | `/api/auth/logout` | public | Clears the session cookie |
| `GET` | `/api/auth/me` | viewer | Current user |
| `GET` | `/api/users` | admin | List users |
| `PATCH` | `/api/users/:id/role` | admin | Change a role `{role}` (the last admin is protected) |
| `GET` | `/api/sources` | viewer | List sources with destination and event counts |
| `POST` | `/api/sources` | developer | Create `{name, slug, description?, signatureHeader?, verifySignature?}` |
| `GET` | `/api/sources/:id` | viewer | Source detail with destinations and ingest URL (secrets masked for viewers) |
| `PATCH` | `/api/sources/:id` | developer | Update name, description, header, verification, `isActive` |
| `POST` | `/api/sources/:id/rotate-secret` | developer | Issue a new signing secret |
| `POST` | `/api/sources/:id/test-event` | developer | Inject a synthetic event `{payload?}` |
| `DELETE` | `/api/sources/:id` | admin | Delete a source and its history |
| `POST` | `/api/sources/:id/destinations` | developer | Add `{name, url, maxAttempts?, timeoutMs?}` (SSRF-checked) |
| `PATCH` | `/api/destinations/:id` | developer | Update a destination or toggle `isActive` |
| `DELETE` | `/api/destinations/:id` | developer | Remove a destination |
| `GET` | `/api/events` | viewer | List events: `page`, `pageSize`, `sourceId`, `status`, `q` (payload or id search), `since`, `until` |
| `GET` | `/api/events/:id` | viewer | Raw body, headers, and every delivery with its attempts |
| `POST` | `/api/events/:id/replay` | developer | Replay to all active destinations, or `{destinationIds}` |
| `POST` | `/api/events/replay` | developer | Bulk replay `{eventIds}` (max 100) |
| `GET` | `/api/deliveries` | viewer | List deliveries: `status` (`DEAD` = the DLQ), `destinationId`, pagination |
| `POST` | `/api/deliveries/:id/retry` | developer | Retry a dead-lettered delivery in place |
| `GET` | `/api/stats` | viewer | 24h totals and an hourly series for the dashboard |

### Signing requests to Relay

```bash
TS=$(date +%s)
SIG=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')
curl -X POST http://localhost:4000/in/<slug> \
  -H 'content-type: application/json' \
  -H "x-webhook-signature: t=$TS,v1=$SIG" \
  -d "$BODY"
```

### Verifying requests from Relay (in your destination)

Each delivery carries `x-relay-signature: t=<ts>,v1=<hex>`, where the hex value is `HMAC_SHA256(destinationSecret, "<ts>.<rawBody>")`. Recompute it over the raw body, compare in constant time, and reject timestamps older than five minutes.

## Environment variables

| Variable | Used by | Default | Description |
| --- | --- | --- | --- |
| `DATABASE_URL` | api, worker | **required** | PostgreSQL connection string |
| `REDIS_URL` | api, worker | **required** | Redis connection string |
| `JWT_SECRET` | api | **required** | At least 32 characters; signs session tokens |
| `API_PORT` | api | `4000` | HTTP port |
| `CORS_ORIGINS` | api | `http://localhost:3000` | Comma-separated allowed origins |
| `PUBLIC_INGEST_BASE_URL` | api | `http://localhost:4000` | Base URL shown for ingest endpoints |
| `RATE_LIMIT_PER_MINUTE` | api | `300` | Management API requests per client per minute |
| `INGEST_RATE_LIMIT_PER_MINUTE` | api | `1200` | Ingest requests per source per minute |
| `WORKER_CONCURRENCY` | worker | `10` | Deliveries processed in parallel |
| `DELIVERY_TIMEOUT_MS` | worker | `10000` | Default per-attempt timeout |
| `ALLOW_PRIVATE_DESTINATIONS` | api, worker | `false` | Allow private-network destinations (enable only for local or demo use) |
| `LOG_LEVEL` | api | `info` | Pino log level |
| `SEED_PASSWORD` | seed | **required for seed** | Password given to the demo users |
| `RECEIVER_URL` | seed | `http://localhost:4100` | Demo receiver base URL for seeded destinations |
| `API_INTERNAL_URL` | web | `http://localhost:4000` | Where the Next.js proxy forwards `/api/*` |
| `POSTGRES_PASSWORD` | compose | **required** | Password for the bundled Postgres container |
| `TEST_DATABASE_URL` / `TEST_REDIS_URL` | tests | local defaults | Databases used by the test suites (wiped on each run) |

## Project structure

```
apps/
  api/                    Fastify API, delivery worker, demo receiver
    drizzle/              SQL migrations
    src/
      app.ts              Fastify app: plugins, error handling, route registration
      routes/             auth, users, sources, destinations, ingest, events, deliveries, stats
      services/           fan-out, replay, DLQ retry, event status aggregation
      worker/             delivery processor + polling loop with recovery sweep
      lib/                signature, backoff, queue, SSRF guard, errors, ids
      db/                 Drizzle schema, client, migrator
      scripts/            seed and send-webhook CLIs
    test/                 unit, API integration, worker integration
  web/                    Next.js dashboard
    src/app/(auth)        login, register
    src/app/(app)         overview, sources, events, dead letters, team
    src/app/api/[...path] same-origin proxy to the API
    src/components        shell, auth context, UI primitives, chart
docker-compose.yml        postgres, redis, migrate, api, worker, receiver, web (+ seed profile)
.github/workflows/ci.yml  lint → typecheck → test → build → docker images
```

## Roadmap ideas

- Per-destination payload transformations and event-type filters
- Delivery metrics exported to Prometheus / OpenTelemetry traces
- Retention policies with archival of old payloads to object storage

## License

[MIT](LICENSE)
