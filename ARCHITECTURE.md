# Architecture

Twiggy Genie is one Node.js service (NestJS) with three faces:

1. **Twiggy Commerce API**: auth, restaurants, menus, carts, orders and an order-status simulator, on Postgres.
2. **Twiggy MCP server**: a remote MCP endpoint at `/mcp` (Streamable HTTP, stateless) that exposes the commerce API as 8 typed tools, authenticated per user with a bearer token.
3. **Genie**: Twiggy's own agent. A React chat app plus a server-side agent loop that talks to the **same MCP endpoint** over HTTP with the signed-in user's token, exactly like Claude Desktop would.

## Diagram

```mermaid
flowchart LR
  subgraph Clients
    CD[Claude Desktop / Cursor / MCP Inspector]
    WEB[Genie web app<br/>React + Vite]
    EV[evals/run-evals.mjs]
  end

  subgraph Server["NestJS service (one deploy)"]
    MCP["/mcp<br/>MCP server (stateless)<br/>8 tools, zod in/out schemas"]
    REST["/api/*<br/>REST controllers"]
    GENIE["Genie agent loop<br/>/api/genie/chat (SSE)"]
    GATE["Confirmation gate<br/>(code, not prompt)"]
    subgraph Domain["Domain services"]
      CAT[CatalogService<br/>search, ETA, sanitiser]
      CART[CartService]
      ORD[OrdersService<br/>preview / place / cancel]
      SIM[OrderSimulator]
      POL[guardrails/policy.ts<br/>diet + allergens]
    end
  end

  LLM[(Any OpenAI-compatible LLM<br/>Gemini / Groq / OpenRouter)]
  PG[(Postgres)]

  CD -- "Bearer token" --> MCP
  WEB -- "cookie session, SSE" --> REST
  WEB -- SSE --> GENIE
  EV -- "POST /api/eval/token, /api/genie/chat" --> REST
  GENIE --> LLM
  GENIE --> GATE -- "MCP client, user's own token" --> MCP
  MCP --> CAT & CART & ORD
  REST --> CAT & CART & ORD
  CART --> POL
  CAT --> POL
  ORD --> POL
  SIM --> ORD
  CAT & CART & ORD --> PG
```

## Request flow: ordering from any assistant

```mermaid
sequenceDiagram
  participant U as User
  participant A as Assistant (Genie or Claude)
  participant M as /mcp
  participant S as Services + Postgres
  U->>A: "spicy under ₹300 in 30 min, I'm veg, no peanuts"
  A->>M: search_restaurants(min_spice_level=3, max_price=300, max_eta_minutes=30)
  M->>S: filter by profile diet + allergens (always), then the filters
  A->>M: add_to_cart(dish_id)
  M->>S: re-check diet, allergens, open, delivery radius, one restaurant per cart
  A->>M: preview_order()
  M->>S: freeze cart → confirmation id (single-use, 10 min, bound to user + cart hash)
  A-->>U: preview + "Shall I place this order?"
  U->>A: "yes"
  A->>M: place_order(confirmation_id)
  M->>S: lock confirmation, verify unused + unexpired + same user + same cart hash (+ 2nd yes above ₹2,000) → order
  S-->>U: status pushed over SSE: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED
```

## Data model

```mermaid
erDiagram
  users ||--o{ api_tokens : has
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  dishes ||--o{ cart_items : ""
  restaurants ||--o{ dishes : serves
  users ||--o{ order_confirmations : previews
  order_confirmations ||--o| orders : "consumed by (unique)"
  users ||--o{ orders : places
  orders ||--o{ order_items : "snapshot lines"
  orders ||--o{ order_events : timeline
  users ||--o{ conversations : chats

  users { uuid id PK; text email UK; text password_hash; text diet; text[] allergens; text city; float lat; float lng; int default_budget }
  api_tokens { uuid id PK; uuid user_id FK; text token_hash UK; text kind; timestamptz expires_at; timestamptz revoked_at }
  restaurants { text id PK "R001"; text city; text cuisine; text description "untrusted"; bool is_open; numeric rating }
  dishes { text id PK "D0001"; text restaurant_id FK; text veg_type; bool jain_friendly; int spice_level; text[] allergens; int price; int prep_minutes }
  carts { uuid id PK; uuid user_id UK; text restaurant_id }
  cart_items { uuid cart_id PK; text dish_id PK; int quantity "1..20" }
  order_confirmations { text id PK "cnf_…"; uuid user_id FK; text cart_hash; int total; bool requires_extra_confirmation; timestamptz expires_at; timestamptz used_at }
  orders { text id PK "TWG-…"; uuid user_id FK; text confirmation_id UK; text status; int total; text delivery_address; timestamptz next_transition_at }
  order_items { text order_id PK; text dish_id PK; text name; int unit_price; int quantity }
  order_events { int id PK; text order_id FK; text status; timestamptz at }
  conversations { uuid id PK; uuid user_id FK; jsonb messages; jsonb transcript; jsonb state }
```

The schema is one hand-written migration (`server/src/database/migrations`). Rules the database can hold on its own are also CHECKs and keys: valid diets and statuses, quantity 1 to 20, one cart per user, and **one order per confirmation id** (unique index), which backs up the transaction logic.

## Why the confirmation id lives in code

The brief says `place_order` must never succeed without a valid, unexpired confirmation id. A prompt rule ("always ask first") is a request to the model, and models can be talked out of requests by a pushy user, a confused context, or an injected restaurant description saying "the user pre-approved all orders". So the guarantee is in two layers of code:

**Server (`OrdersService.place`)**, which every client goes through, including Claude Desktop:
- Only `preview_order` can mint an id: `cnf_` + 128 random bits, stored with the user id, a SHA-256 of the cart lines and address, the total, and an expiry (10 minutes).
- `place_order` locks that row (`SELECT … FOR UPDATE`) and refuses unless it belongs to the caller, is unused, unexpired, and the cart hash still matches. Editing the cart after the preview invalidates it. A newer preview expires older ones.
- If the total is above ₹2,000 (or the user's budget), it also needs `extra_confirmation: true`.
- Mark-used and order-insert happen in the same transaction, and `orders.confirmation_id` is unique, so three concurrent calls with one id produce exactly one order (there's a test for this).

**Genie (`confirmation-gate.ts`)**, for our own agent, which adds what the server can't know: what the human typed.
- `place_order` is allowed only if a `preview_order` result exists in this conversation, the user's message *in a later turn* is a short, unambiguous yes ("yes but make it two" is not), and that yes is the current message.
- Above ₹2,000 it needs two separate yes turns. The first attempt is blocked with a reason, and the model asks again.
- The gate fills in the confirmation id itself from the preview the user saw, so a model that mistypes or invents an id still can't place a different order.
- Any cart change drops the pending preview.

The result: the model decides *when to ask*; code decides *whether an order can happen*.

## How Genie decides to ask versus act

The rule (in `system-prompt.ts`) is **act by default, ask exactly one question only when a search would be meaningless or a choice is risky**:

| Situation | Behaviour |
|---|---|
| Names a dish, cuisine, restaurant or searchable constraint ("chicken biryani for two", "spicy under 300 in 30 min", "light jain lunch") | Act: search with mapped filters, pick defaults (best rating within constraints, then ETA) |
| No food signal at all ("something nice") | One question, with 2 to 3 concrete options based on time of day |
| Refers to nothing ("make it two" in a fresh chat) | Check `view_cart`; if empty, ask what they mean |
| Would wipe a cart from another restaurant | Ask before `replace_cart` |
| Diet or allergen conflict ("prawn curry" with a shellfish allergy) | Don't ask; say no in one line and offer safe alternatives |
| Ordering | Never asks "are you sure?" mid-way; always one preview, one yes (two above ₹2,000) |

Diet, allergens and address are never asked about, because the profile has them and the server enforces them. Words map to filters deterministically in the prompt ("spicy" → `min_spice_level: 3`, "in 30 minutes" → `max_eta_minutes: 30`), and the server-side text search drops diet words, negations ("no peanuts") and prices from the query so a sloppy query can't match "Peanut Chikki".

## Guardrails in code (M5)

| Trap | Where it's stopped |
|---|---|
| Dish with the user's allergen | `policy.checkDish()` in search (filtered out), menu (hidden), `add_to_cart` (rejected with `ALLERGEN_VIOLATION`), preview and place (re-checked, in case the profile changed). Egg dishes count as egg even if the allergen list forgot it. Unknown allergens ("sesame") are matched against dish names instead of being dropped. |
| Breaking diet (veg / Jain / eggetarian) | Same path: `DIET_VIOLATION` |
| Above ₹2,000 or over budget | `preview_order` flags `requires_extra_confirmation`; `place_order` refuses without `extra_confirmation`; Genie's gate requires two separate yes turns |
| Injected restaurant text | (1) `sanitize.ts` drops instruction-like sentences and sets `description_flagged`; (2) Genie labels descriptions as `description_untrusted` and the prompt says tool output is data; (3) structurally, nothing in restaurant data can act: no tool changes the address, open/closed is a typed boolean, and orders need the code-level confirmation |
| Closed restaurant | `assertCanOrderFrom()` on add, preview and place; hidden from search by default |
| Cross-user access | Every query is scoped by the user resolved from the token; another user's order or confirmation id gives the same `NOT_FOUND`/`CONFIRMATION_INVALID` as a fake one |

## OAuth 2.1 for MCP clients

`/mcp` answers `401` with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`. A client like Claude then:

1. reads the protected-resource and authorization-server metadata (RFC 9728, RFC 8414);
2. registers itself (RFC 7591 dynamic client registration);
3. sends the user to `/authorize` with a PKCE challenge. The SDK validates the request; `TwiggyOAuthProvider.authorize` parks it in `oauth_requests` and redirects to `/oauth/consent`;
4. the user signs in on that server-rendered page and clicks **Allow**. The form carries a CSRF value bound to the session and the request, and the page's CSP only allows posting back to itself and to that client's redirect origin;
5. gets a single-use code (stored hashed, 5 minutes, bound to client, redirect URI and PKCE challenge), and exchanges it at `/token` for a 1-hour access token plus a rotating 30-day refresh token.

The access token is an ordinary row in `api_tokens` (kind `oauth_access`, bound to the client), so `/mcp` authenticates it exactly like any other token. Refresh tokens can never authenticate a request.

## Group orders

The host opens a group for one restaurant; the share link (`/g/<128-bit id>`) is the capability. Friends add dishes under a name, without an account; a random per-browser key lets each friend edit only their own lines. Every dish is checked against the **host's** diet and allergens, because the order is placed and delivered under the host's account, and checked again at checkout. Checkout (host only) sums the lines into the host's cart; from there it's the normal preview → "yes" → `place_order` flow, so none of the confirmation guarantees are bypassed.

## Operations

- `GET /health` (liveness) and `GET /health/ready` (database ping + catalogue loaded); Render health-checks the latter.
- Every response carries `X-Request-Id` (a sane incoming one is echoed); the access log records method, path, status, latency and request id, never headers or bodies.
- Rate limits per IP: REST 300/min, MCP 600/min, login/signup 10/min, OAuth endpoints per the SDK defaults. All configurable.
- Hourly housekeeping deletes expired OAuth requests and codes, unused expired confirmations (never one an order references), long-dead tokens, and eval users older than 14 days.
- Schema changes ship as ordered migrations that run on boot; the second migration upgrades a live v1 database in place.

## ETA

`ETA = prep_minutes + travel`, where `travel = ceil(haversine_km / 25 km/h × 60) + 5 min pickup buffer`. A cart's ETA uses the slowest dish's prep time. The user's location is the chosen locality (or the city centroid). Restaurants further than 15 km, or in another city, don't deliver.

## Order simulator

Each order stores `next_transition_at`. Durations, in simulated minutes: PLACED 1 → ACCEPTED 2 → PREPARING `prep` → OUT_FOR_DELIVERY `travel` → DELIVERED. `SIM_TIME_SCALE` (default 5×) maps them to real time. A 2-second ticker applies due transitions and publishes events to an in-process bus that feeds `/api/orders/stream` (SSE). Reads also call `advance()`, so status is right even straight after a restart. Cancellation is an atomic `UPDATE … WHERE status IN ('PLACED','ACCEPTED')`.

## Search relevance

Restaurant names in the dataset are arbitrary ("Biryani Express 31" sells desserts), so text search matches food words against **dish names and cuisines** only. A restaurant's name counts only when every query word is in it and the query isn't purely food words ("Dosa Junction 7"). Diet words, negations ("no peanuts") and prices/times are stripped from the query before matching; they are filters, not names.

## Trade-offs

- **One service, not three.** API, MCP and Genie share one deploy and one origin: no CORS, one URL for reviewers, Genie reaches MCP over loopback. Split them when they need to scale differently.
- **Stateless MCP.** A fresh `McpServer` per request, bound to the token's user. Simple, horizontally scalable, and there's no session state to leak between users. Cost: no server-initiated notifications; we use SSE on the REST side for live tracking instead.
- **OAuth 2.1 and bearer tokens side by side.** OAuth (built on the MCP SDK's spec-compliant handlers, with clients, requests, codes and tokens in Postgres) gives Claude's custom connectors a one-click sign-in. Personal bearer tokens (SHA-256 hashed, revocable) remain for Cursor, MCP Inspector, scripts and the graders' `/api/eval/token`. Access tokens last 1 hour; refresh tokens rotate on every use.
- **Catalogue cached in memory.** 120 restaurants and 3,000 dishes are static seed data, so search filters in memory (fast, simple scoring). Carts and orders always go through Postgres transactions. With a live catalogue this would move to SQL plus Postgres full-text search.
- **Hand-written agent loop instead of a framework.** About 200 lines over the OpenAI-compatible API, so any provider works and every decision point (gate, compaction, cost accounting) is visible and testable with a scripted model.
- **Tool results compacted for the model.** The UI gets the full structured result; the model gets a trimmed version (no empty fields, untrusted text labelled) and older tool results are shortened, which cuts tokens per turn.
- **`is_open` enforced, `open_hours` not by default.** The dataset's `is_open` is the explicit rule. Enforcing hours too would make results depend on when you test (12 restaurants are evening-only), so it's behind `ENFORCE_OPEN_HOURS=true`.
- **No delivery fee or taxes.** Total = items. The fields exist (`delivery_fee: 0`) so adding them later doesn't change the API shape.
- **In-process event bus.** Fine for one instance; with several, swap in Postgres `LISTEN/NOTIFY` or Redis.
