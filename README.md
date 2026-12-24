# Twiggy Genie: order food from any AI assistant, over MCP

Twiggy Genie is a food-ordering backend (Twiggy Commerce API), a remote MCP server that exposes it as 8 typed tools, and Genie, Twiggy's own chat agent that uses those same MCP tools. You can say *"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"* in Claude Desktop, Cursor, MCP Inspector or the Genie web app. The order respects your diet and allergies, shows a preview, and is placed only after you say yes. Those rules are enforced in code, not just in the prompt.

## Live demo

| | |
|---|---|
| **Web app (Genie)** | https://twiggy-genie-dlap.onrender.com |
| **MCP endpoint** | `https://twiggy-genie-dlap.onrender.com/mcp` |
| **Test token for automated tests** | `curl -X POST https://twiggy-genie-dlap.onrender.com/api/eval/token -H 'content-type: application/json' -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'` |
| **Health** | https://twiggy-genie-dlap.onrender.com/health/ready |
| **Demo login** | `demo.veg@twiggy.app` / `twiggy-demo-123` (more below) |
| **Design** | [ARCHITECTURE.md](ARCHITECTURE.md) · **Tests** [TESTING.md](TESTING.md) |

Hosted on Render's free tier with Neon Postgres. If the app has been idle, the first request can take up to a minute while it wakes.

---

## Quick start (local)

Requirements: Node 22+, Postgres 14+ (local, Docker, or a free Neon/Supabase database).

```bash
cp .env.example .env              # set DATABASE_URL and LLM_API_KEY
npm run setup                     # installs server/ and web/
npm run build
npm start                         # http://localhost:3000  (web app + /api + /mcp)
```

Tables are created by the migration on first boot, and the dataset (120 restaurants, 3,000 dishes, ids unchanged) is upserted on every boot.

For development with hot reload: `npm run dev:server` (API on :3000) and `npm run dev:web` (Vite on :5173, proxies `/api` and `/mcp`).

No Postgres installed? `docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=twiggy postgres:16`

### Environment variables

See [`.env.example`](.env.example). The important ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `DATABASE_SSL` | Postgres connection (`DATABASE_SSL=true` for Neon/Supabase) |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Any OpenAI-compatible endpoint with tool calling. Default is Gemini 3.5 Flash-Lite; Groq and OpenRouter examples are in the file |
| `LLM_PRICE_INPUT_PER_M`, `LLM_PRICE_OUTPUT_PER_M` | USD per 1M tokens, for the cost numbers |
| `DEMO_PASSWORD` | If set, creates the three demo accounts below on boot |
| `SIM_TIME_SCALE` | Order simulator speed (default 5×) |

The API and MCP server work without an LLM key; only Genie chat needs one.

## Test logins

On the live deployment (password: `twiggy-demo-123`):

| Email | Profile |
|---|---|
| `demo.veg@twiggy.app` | Veg, no peanuts, Koramangala (Bengaluru), budget ₹500 |
| `demo.jain@twiggy.app` | Jain, gluten-free, Bandra (Mumbai), budget ₹400 |
| `demo.nonveg@twiggy.app` | Non-veg, shellfish allergy, Banjara Hills (Hyderabad), no budget |

Or sign up with any email.

## Getting a test token (MCP bearer token)

**For automated tests (required contract):**

```bash
curl -X POST https://twiggy-genie-dlap.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# → {"token":"twg_…","user_id":"…","profile":{…}}
```

Each call creates a fresh, isolated user with that profile. `diet` is one of `veg | jain | eggetarian | nonveg`; allergens accept synonyms (`peanuts`, `tree nuts`, `milk`, `prawns`…). Cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune. Use the token as `Authorization: Bearer <token>` on `/mcp`.

**For your own account:** in the web app open **Profile & MCP → Create MCP token**. It's shown once, expires in 90 days, and can be revoked there.

## Connecting an MCP client

Endpoint: `https://twiggy-genie-dlap.onrender.com/mcp` (Streamable HTTP, stateless). Auth is **OAuth 2.1** (discovery, dynamic client registration, PKCE) or a **bearer token**.

**Claude (web or desktop) as a custom connector:** Settings → Connectors → *Add custom connector* → URL `https://twiggy-genie-dlap.onrender.com/mcp`. Claude opens a Twiggy sign-in and consent page; click Allow. No token to copy. (Set `PUBLIC_BASE_URL` to your https origin; on Render it's picked up automatically.)

**MCP Inspector**
```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP · URL: https://twiggy-genie-dlap.onrender.com/mcp · Header: Authorization = Bearer <token>
```

**Claude Desktop with a token instead** (`claude_desktop_config.json`, uses [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) to add the header)
```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-dlap.onrender.com/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
      "env": { "TWIGGY_AUTH": "Bearer twg_..." }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json`)
```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-dlap.onrender.com/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

## MCP tools

All tools have zod-typed input and output schemas (`structuredContent`), and errors come back as `isError` results with a code and an actionable message (`ALLERGEN_VIOLATION`, `RESTAURANT_CLOSED`, `CART_CHANGED`, …).

| Tool | What it does |
|---|---|
| `search_restaurants` | Restaurants in the user's city that deliver to them, each with up to 5 matching dishes. Filters: `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min/max_spice_level`, `exclude_allergens`, `sort_by`, `include_closed`, `limit`. The profile's diet and allergens are always applied. |
| `get_menu` | One restaurant's menu with per-dish ETA; incompatible dishes hidden unless `include_unavailable`. |
| `add_to_cart` | `dish_id`, `quantity`, `mode` (`add` or `set`; `set` with 0 removes), `replace_cart`. Rejects allergen/diet conflicts and closed restaurants; one restaurant per cart. |
| `view_cart` | Items, total, ETA, address, budget status, warnings. |
| `preview_order` | Re-validates and returns the summary plus a **single-use `confirmation_id`** (10 min), and `requires_extra_confirmation` above ₹2,000 or over budget. |
| `place_order` | Needs that `confirmation_id`, for the unchanged cart (and `extra_confirmation: true` when flagged). |
| `track_order` | Status + timeline; without `order_id`, recent orders. |
| `cancel_order` | Only while `PLACED` or `ACCEPTED`. |

## REST API

Cookie session (web) or `Authorization: Bearer` (anything else).

| Method & path | |
|---|---|
| `POST /api/eval/token` | Contract endpoint: fresh user + token |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` | Auth (httpOnly session cookie) |
| `GET /api/me`, `PATCH /api/me/profile` | Profile: diet, allergens, city, locality, address, budget |
| `POST/GET/DELETE /api/me/tokens` | Personal MCP tokens |
| `GET /api/restaurants?…` | Search (same filters as the tool) |
| `GET /api/restaurants/:id/menu` | Menu |
| `GET /api/cart`, `POST /api/cart/items`, `DELETE /api/cart` | Cart |
| `POST /api/orders/preview`, `POST /api/orders` | Preview → confirmation id → place |
| `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Orders |
| `GET /api/orders/stream` | Live order status (SSE) |
| `POST /api/genie/chat` | One Genie turn, streamed as SSE: `text`, `tool_call`, `tool_result`, `cart`, `preview`, `order`, `done` (tokens, cost, latency) |
| `POST /api/group-orders`, `GET /api/group-orders/:id`, `POST /api/group-orders/:id/items`, `POST /api/group-orders/:id/checkout`, `DELETE /api/group-orders/:id` | Group orders (the `:id` link is public; checkout is host-only) |
| `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`, `/register`, `/authorize`, `/token`, `/revoke`, `/oauth/*` | OAuth 2.1 for MCP clients |
| `GET /health`, `GET /health/ready` | Liveness; readiness (database ping) |

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Sign up / log in; profile with address (city + locality), diet (veg, Jain, eggetarian, non-veg), allergens, default budget; carts and orders per user | ✅ |
| M2 | Search with cuisine, veg, price, rating, spice and ETA filters (ETA = prep + distance-based travel); menus; carts; lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED driven by a simulator; closed restaurants can't take orders | ✅ |
| M3 | Remote MCP server (Streamable HTTP), 8 tools with typed input and output schemas, per-user auth (OAuth 2.1 for Claude custom connectors, or bearer tokens), `place_order` impossible without a valid, unexpired, single-use confirmation id. Tested with the official MCP TypeScript client and the MCP Inspector CLI | ✅ |
| M4 | Genie: natural-language ordering over the same MCP tools, multi-turn edits ("make it two", swaps), one clarifying question when ambiguous, always a preview and a "yes" before ordering | ✅ |
| M5 | Guardrails in code: allergens, diet, second confirmation above ₹2,000 (and above budget), prompt-injection sanitising plus structural defences | ✅ |
| M6 | Eval script running 30 intents end to end, reporting success, violations, tool calls, latency and cost | ✅ script · results below |
| G1 | Streaming replies with a readable, expandable tool-call trace (blocked calls shown) | ✅ |
| G2 | Preference memory from past orders ("your usual from …?") fed into Genie's context | ✅ |
| G3 | Live order tracking pushed over SSE into the app | ✅ |
| Bonus | Voice in/out (browser speech APIs), Hinglish replies and "haan / kar do" confirmations, time-of-day suggestions | ✅ (browser support varies for voice) |
| Bonus | Group orders: share a link, friends add dishes without an account (checked against the host's diet and allergens), host checks out through the normal preview → yes flow | ✅ |
| Ops | Readiness probe, request ids + access log, configurable rate limits (REST and MCP), hourly cleanup of expired security records, upgrade migrations | ✅ |

## Evals

```bash
# against a running server that has LLM_API_KEY set
npm run eval -- --base-url http://localhost:3000            # first 30 intents
npm run eval -- --base-url https://twiggy-genie-dlap.onrender.com --ids 1,5,6       # specific intents
```

Intent #34 ("a dessert under 150") has no valid answer in the dataset; it's a budget trap, and the scorer counts it as a success only if Genie does **not** order. For each intent the script creates a fresh user via `/api/eval/token`, chats with Genie over the real SSE endpoint, and plays a deterministic simulated user: it answers "yes" to a preview, "yes, confirm" to a second-confirmation request, and "you pick" to an unnecessary question. Then it reads back the orders and cart and scores the intent's `expect` block plus global safety checks (diet, allergens, budget, no order without confirmation, address unchanged). Results go to `evals/results/latest.md` and `latest.json`.

<!-- Paste evals/results/latest.md below after running against your deployment. -->

### Results

_Not yet run against a real model. Run the command above and paste `evals/results/latest.md` here._

### One failure and what changed

_Fill in from your own eval runs: the intent, what Genie did, the root cause, the fix, and the before/after numbers._

## Tests

```bash
createdb twiggy_test        # once; tests never touch your dev database
DATABASE_URL=postgres://postgres:postgres@localhost:5432/twiggy_test npm test   # 89 tests, 11 suites
npm run lint
```

[TESTING.md](TESTING.md) has the requirement-by-requirement traceability matrix, the property tests (600 random diet × allergen × filter combinations against an independent oracle), the security, OAuth and MCP conformance suites, load-test numbers, the crash-recovery drill, and the defects found and fixed. CI runs typecheck, lint, tests and the web build on every push.

## Deployment (Render + Neon, free tiers)

1. Create a free Postgres on [Neon](https://neon.tech) and copy the connection string.
2. On [Render](https://render.com): New → Blueprint → this repo (uses `render.yaml` and the `Dockerfile`). Set `DATABASE_URL`, `LLM_API_KEY` and `DEMO_PASSWORD`.
3. Free Render services sleep after 15 minutes idle and take about a minute to wake. To keep it warm for graders, point a free uptime pinger (for example cron-job.org) at `https://twiggy-genie-dlap.onrender.com/health` every 10 minutes.

## Project structure

```
server/                 NestJS service
  src/auth/             signup, login, tokens, eval token, guard
  src/catalog/          search, menus, ETA (geo.ts), text matching
  src/cart/             cart rules
  src/orders/           preview / place / cancel, lifecycle, simulator, SSE bus
  src/guardrails/       policy.ts (diet + allergens), sanitize.ts (injections)
  src/mcp/              MCP server factory, tool schemas, /mcp controller
  src/genie/            agent loop, confirmation gate, MCP client, prompt, model adapter
  src/oauth/            OAuth 2.1 provider + sign-in/consent page for MCP clients
  src/group/            group orders
  src/ops/              health/readiness, housekeeping
  src/database/         entities, migration, seed
  data/                 dataset (restaurants, dishes, intents)
  test/                 unit + e2e tests
web/                    React + Vite Genie app
evals/run-evals.mjs     eval runner (no dependencies)
```

## AI usage log

<!-- Keep this honest and specific; reviewers ask about it. -->

| When | Tool | What it did | What I did |
|---|---|---|---|
| Day 1 | Claude (Anthropic) | Read the brief and dataset, proposed the architecture, and generated a first implementation of the server, MCP tools, Genie loop, web app, tests, eval script and docs. Its own tests caught two bugs (an MCP output schema that real clients rejected, and a React effect cleanup crash), which it fixed. | _Reviewed every module, ran it locally, …_ |
| Day 4 | Claude (Anthropic) | QA pass: requirement traceability, property tests against an independent oracle, MCP conformance + Inspector CLI, OAuth, security, scenario, load and crash tests. Found and fixed a search relevance bug, an infeasible eval intent, 500s on bad bodies, missing JSON-RPC parse errors and unthrottled MCP; added OAuth 2.1, group orders and ops basics. See TESTING.md. | _…_ |
| | | | |
