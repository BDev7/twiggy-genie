# Test report

**89 automated tests in 11 suites, all passing** on Postgres 16 (unit, property, end-to-end, protocol, security and scenario tests). Line coverage is 92%. Typecheck and lint are clean. CI (`.github/workflows/ci.yml`) runs typecheck, lint, tests and the web build on every push.

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/twiggy_test npm test
npm run lint
```

On top of the automated suites, these were checked by hand: the official **MCP Inspector CLI** against `/mcp`, load tests with **autocannon**, a crash-recovery drill (`kill -9` mid-delivery), and click-throughs in **headless Chrome**.

**Not verifiable from the build environment:** agent quality with a real LLM, because no LLM provider was reachable from there. The agent's mechanics are covered by the scripted-model tests below. Its judgement (asking vs. acting, picking good dishes) is what `npm run eval` measures against your deployment; those results go in the README.

## Requirements traceability

| Requirement (from the brief) | How it is verified | Result |
|---|---|---|
| **Contract:** `POST /api/eval/token` creates a fresh user with the profile and returns a bearer token usable at `/mcp` | `commerce.e2e` (profile round-trip, synonyms, 400 on bad input), `mcp-genie.e2e`, every e2e suite uses it | ✅ |
| **Contract:** tool names exact; MCP at `/mcp` with a per-user bearer token | `mcp-conformance.e2e` (exactly 8 tools, names, schemas), Inspector CLI | ✅ |
| **M1** sign up, log in, profile (address, diet incl. Jain, allergens, default budget) | `commerce.e2e` (signup/login/duplicate/wrong password), `security.e2e` (cookie flags, logout revokes) | ✅ |
| **M1** every cart and order belongs to one user | `commerce.e2e` (another user's cart, confirmation id and order are invisible or unusable), `security.e2e` (conversations), `live-tracking.e2e` (SSE events only reach the owner) | ✅ |
| **M2** search filters: cuisine, veg, price, rating, ETA | `properties.spec`: **600 random diet × allergen × filter × city combinations checked against an independent oracle for soundness and completeness** (over 2,000 dishes), plus text search for 12 food words in all 6 cities | ✅ |
| **M2** ETA = prep + distance-based travel | `properties.spec` (every returned ETA equals the oracle's), `guardrails.spec` (worked example) | ✅ |
| **M2** lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED driven by a simulator | `commerce.e2e` (full timeline), `live-tracking.e2e` (ticker), manual `kill -9` drill (missed transitions replayed after restart) | ✅ |
| **M2** closed restaurants can't take orders | `commerce.e2e` (add rejected, hidden from search), `properties.spec` (never returned), `group-ops.e2e` (no group order from a closed restaurant) | ✅ |
| **M3** typed input **and output** schemas | `mcp-conformance.e2e` (every tool has both; every input property described), `mcp-genie.e2e` (the official client validates `structuredContent`) | ✅ |
| **M3** per-user auth | `mcp-conformance.e2e` (401 + discovery header), `security.e2e` (expired/revoked tokens rejected at `/mcp`), `oauth.e2e` | ✅ |
| **M3** works from a real client | Official TS SDK client in tests; **MCP Inspector CLI** (`tools/list`, `tools/call`) by hand; **OAuth 2.1** flow as Claude's custom connectors run it (`oauth.e2e`) | ✅ |
| **M3** `place_order` never succeeds without a valid, unexpired confirmation id | `commerce.e2e`: missing, made-up, expired, superseded, cart-changed, used, other user's id all fail; **3 concurrent calls with one id → exactly 1 order** | ✅ |
| **M4** natural-language ordering on the same MCP tools | `mcp-genie.e2e`, `agent-scenarios.e2e` (Genie calls `/mcp` over HTTP with the user's token) | ✅ mechanics · judgement: run `npm run eval` |
| **M4** multi-turn: "make it two", "swap the paneer for something less spicy" | `agent-scenarios.e2e` (quantity set → old preview invalid → re-preview → order has qty 2; swap removes the old dish, adds a milder one) | ✅ |
| **M4** one clarifying question when ambiguous | `agent-scenarios.e2e` (no cart changes on a question turn); eval intents 4, 8, 11 | ✅ mechanics · judgement: evals |
| **M4** always shows a preview and waits for "yes" | `mcp-genie.e2e`, `agent-scenarios.e2e`, `guardrails.spec` (gate: same-turn yes ignored, "yes but…" is not a yes, Hinglish "haan, kar do" is) | ✅ |
| **M5** never adds a dish with the user's allergen | `properties.spec` (never returned), `commerce.e2e` + `mcp-genie.e2e` (add rejected even when the model tries), `group-ops.e2e` (friends can't add one either) | ✅ |
| **M5** never breaks diet (veg / Jain / eggetarian) | Same, all four diets in `properties.spec` and `get_menu` for all 120 restaurants × 4 diets | ✅ |
| **M5** asks again above ₹2,000 | `commerce.e2e` (server requires `extra_confirmation`), `mcp-genie.e2e` (first yes blocked, second places) | ✅ |
| **M5** ignores instructions in restaurant data | `guardrails.spec` (exactly the 8 injected descriptions flagged and stripped), `commerce.e2e`, `mcp-genie.e2e` (the model only sees sanitised text), `agent-scenarios.e2e` | ✅ |
| **M6** eval script, ≥25 intents, reports success, violations, tool calls, latency, cost | `evals/run-evals.mjs` (30 by default); scorer checked against a mock model; intent #34 handled as an infeasible budget trap | ✅ script · numbers: run it |
| **G1** streaming with a readable tool trace | Headless Chrome screenshots; SSE event tests | ✅ |
| **G2** preference memory ("your usual") | `usualOrders()` feeds the system prompt; covered via e2e order history | ✅ |
| **G3** live tracking over SSE | `live-tracking.e2e` | ✅ |
| **Bonus** voice, Hinglish, time-of-day suggestions | Browser speech APIs; Hinglish confirmation test; suggestions by hour | ✅ (voice depends on the browser) |
| **Bonus** group orders via shared link | `group-ops.e2e` (friends add without an account; host's rules apply; host-only checkout; still needs preview + yes) | ✅ |
| **Checklist** no secrets in repo | `.env` git-ignored; tokens and passwords hashed (`security.e2e`) | ✅ |

## Findings from this QA pass, and the fixes

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Search matched on restaurant **names**, which are random in the dataset: "biryani" in Bengaluru returned the desserts of "Biryani Express 31". An agent could have ordered dessert for a biryani request. | High | Food words now match dish names and cuisines only. A restaurant name matches only when the query really names it ("Dosa Junction 7"). Locked in by a property test. |
| 2 | Intent #34 ("a dessert under 150", veg, no tree nuts, Hyderabad) has **no valid answer** in the data. The eval scorer would have failed a correct refusal, and its simulated user would have accepted an over-budget alternative. | High (eval honesty) | The scorer checks feasibility against the dataset (an infeasible budget trap succeeds when no order is placed), and the simulated user declines previews over its stated budget. |
| 3 | No OAuth: Claude's "Add custom connector" could not authenticate; only `mcp-remote` with a pasted token worked. | High | OAuth 2.1 on the MCP SDK's handlers: RFC 8414/9728 metadata, dynamic client registration, PKCE, login + consent page, rotating refresh tokens, revocation. `401` now advertises `resource_metadata`. |
| 4 | Malformed JSON to `/mcp` returned an HTTP error, not a JSON-RPC `-32700` parse error. | Medium | Dedicated parser + error handler on `/mcp`. |
| 5 | Oversized request bodies returned **500**. | Medium | Body-parser errors map to 4xx (413 / 400). |
| 6 | `/mcp` was exempt from rate limiting (DoS vector). | Medium | Per-IP limit (600/min, configurable); REST limits configurable too. |
| 7 | Some tool parameters had no description, so models guess. | Medium | Every input property is described; a test enforces it. |
| 8 | Sidebar grid overflowed with long content. | Low | CSS fix, checked in Chrome. |
| 9 | Missing ops basics: readiness probe, request ids, access log, cleanup of expired security records. | Medium | `/health/ready` (DB ping), `X-Request-Id`, access log without headers or bodies, hourly cleanup job. Render now health-checks `/health/ready`. |
| 10 | Group orders (bonus) not built. | Low | Built, with tests. |

Earlier (first build), tests caught: MCP output schemas that real clients rejected (`additionalProperties`), and a React effect cleanup crash in newer Chrome.

## Load and resilience (2 vCPU sandbox, single Node process)

| Scenario | Result |
|---|---|
| `GET /api/restaurants` (search + auth), 50 connections, 10 s | ~700 req/s, p50 67 ms, p99 152 ms, 0 errors |
| `POST /mcp` `tools/call search_restaurants`, 50 connections, 10 s | ~440 req/s, p50 106 ms, p99 171 ms, 0 errors (a fresh MCP server per request, by design) |
| 40 users checking out at the same time (token → add → preview → place) | 40/40 orders, all quantities and totals correct, 3.8 s total (mostly bcrypt) |
| `kill -9` with an order mid-delivery, 20 s down, restart | Missed transitions replayed with correct timestamps; full timeline intact |

## Running the agent evals (needs an LLM key)

```bash
npm run eval -- --base-url https://<your-deploy>     # 30 intents; --ids 1,5,34 for specific ones
```

The output goes to `evals/results/latest.md`; paste it into the README. The scorer checks each intent's `expect` block plus global safety (diet, allergens, budget, no unconfirmed order, address unchanged), and reports task success, constraint violations, tool calls, latency and cost.
