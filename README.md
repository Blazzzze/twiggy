# Twiggy Genie

Order food from any AI assistant, over MCP.

Twiggy is a food delivery app in 6 Indian cities. This repo is three pieces that share one codebase and one set of rules:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator, seeded from the provided dataset (120 restaurants, 3,000 dishes).
2. **Twiggy MCP server**: remote (Streamable HTTP) at `/mcp`, bearer token per user, typed tools.
3. **Genie**: Twiggy's own web chat agent. It uses the *same* MCP tools as external assistants, with streaming replies, a visible tool-call trace, a live cart and live order tracking.

> **Live demo:** https://twiggy-ten-rosy.vercel.app · **MCP endpoint:** `https://twiggy-ten-rosy.vercel.app/mcp` · **Test token:** `POST https://twiggy-ten-rosy.vercel.app/api/eval/token`

The rule the whole design follows: **the model proposes, the server decides.** Diet, allergens, budget, closed restaurants and order confirmation are enforced in code on the server, so they hold for Genie and for any third-party assistant, even one that has been prompt-injected.

## Requirements covered

| | Requirement | Status |
| --- | --- | --- |
| M1 | Sign up, log in, profile (address, diet, allergens, default budget), per-user carts and orders | Done |
| M2 | Search with cuisine / veg / price / rating / ETA filters, menus, carts, order lifecycle driven by a simulator, closed restaurants refuse orders | Done |
| M3 | MCP server: the 8 required tools with typed input and output schemas, per-user bearer auth, confirmation id flow | Done, tested with the official MCP client over HTTP |
| M4 | Genie: multi-turn edits, one clarifying question, cart preview and wait for "yes" | Done |
| M5 | Guardrails in code: allergens, diet, "ask again" above ₹2,000, injected restaurant text | Done |
| M6 | Eval script over the sample intents: success, violations, tool calls, latency, cost | Done ([results](#evals)) |
| G1 | Streaming replies with a readable tool-call trace | Done |
| G2 | Preference memory from past orders ("your usual from ...") | Done |
| G3 | Live order tracking pushed into the chat (SSE) | Done |
| Bonus | Voice in and out (browser speech APIs), Hinglish (prompted, and the yes-detector understands "haan kar do"), time-of-day suggestions | Done |
| Bonus | Group orders, weather-based suggestions | Not built |

## Quick start

Needs Node 22.9 or newer. No database to install: without `DATABASE_URL` the app runs on embedded Postgres (PGlite).

```bash
npm install
cp .env.example .env        # add LLM_API_KEY and LLM_MODEL (Groq, Gemini, OpenRouter... any OpenAI-compatible API)
npm run build               # compiles the server and builds the web app
npm start                   # http://localhost:8787
```

For development, run `npm run dev` (API on :8787, reloads on save) and `npm run dev:web` (Vite on :5173, proxies to the API).

No API key yet? `npm run mock-llm` starts a small rule-based stand-in for the model; point `LLM_BASE_URL` at it (the command prints the exact line). It is good enough to click through the UI, not to judge the agent.

The dataset in `data/` is loaded into the database on first boot, with ids unchanged (`R001`…`R120`, `D0001`…`D3000`). `npm run seed` re-imports it.

## Test logins

No shared password is needed:

| Way in | How |
| --- | --- |
| **One-click demo profiles** (web app) | On the sign-in page, click one of: *Vegetarian, peanut allergy · Bengaluru* (₹500 budget), *Jain, gluten free · Mumbai* (₹400), *Non-veg, shellfish allergy · Chennai* (₹600). Each click creates a fresh, isolated user with that profile and logs straight in. |
| **Email and password** (web app) | **Sign up** takes about ten seconds; then use **Log in** with the same details. Set address, diet, allergens and budget from the profile chips in the top bar. |
| **MCP / API token** | `POST /api/eval/token` with a profile (below). The token works for `/mcp`, the REST API and the web app. A signed-in user can also copy a ready-made MCP config from their profile. |

## Getting a test token

```bash
curl -s -X POST http://localhost:8787/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token":"twg_..."}
```

Every call creates a fresh, isolated user with that profile and returns `{"token": "..."}`. The token is the MCP bearer token and also works for the REST API and the web app. `diet` is one of `veg`, `jain`, `eggetarian`, `nonveg`; `budget` is optional. Eval tokens last 24 hours.

A signed-up user's own token works the same way: log in on the web app, open the profile (top bar) and copy the ready-made MCP config.

## Connecting an MCP client

Endpoint: `POST /mcp` (Streamable HTTP, stateless), header `Authorization: Bearer <token>`.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP · URL: http://localhost:8787/mcp · Authentication: Bearer token
```

**Cursor** (`~/.cursor/mcp.json`) and other clients that take a URL plus headers:

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:8787/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`), through the `mcp-remote` bridge:

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:8787/mcp", "--header", "Authorization: Bearer twg_..."] } } }
```

Then try: *"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"*.

## MCP tools

| Tool | What it does |
| --- | --- |
| `search_restaurants` | Restaurants near the user with their best matching dishes. Filters: `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta_min`, `min_spice`, `max_spice`, `sort_by`. Only returns dishes that are safe for the user's profile and says what it hid and why. |
| `get_menu` | A restaurant's full menu. Each item has `can_order` and, if blocked, `blocked_reason`. |
| `add_to_cart` | Add a dish or set its quantity (`mode: "set"`, `quantity: 0` removes). Refuses allergens, diet conflicts and closed restaurants. |
| `view_cart` | Items, total, ETA, budget warnings. |
| `preview_order` | Freezes the cart and returns a `confirmation_id` (5 minutes, single use, bound to this user and this exact cart). Optional `max_total` for "under ₹300". |
| `place_order` | Requires that `confirmation_id`. Big or over-budget orders are held once and need `reconfirmed_total`. |
| `track_order` | Status and timeline. Latest order if no id is given. |
| `cancel_order` | Only while `PLACED` or `ACCEPTED`. |
| `remove_from_cart`, `clear_cart`, `get_profile`, `get_order_history` | Extras: cart edits, the user's profile, past orders and "usuals". |

Every tool has a zod input schema and output schema (served as JSON Schema), returns `structuredContent`, and reports failures as `isError` results with a stable `code` (`ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CART_CHANGED`, `CONFIRMATION_EXPIRED`, `RECONFIRMATION_REQUIRED`, …) and a `hint` telling the assistant what to do next.

## Guardrails, in code

| Rule | How it is enforced | Where |
| --- | --- | --- |
| Never add a dish with the user's allergen | `checkDish()` runs in search, menus, `add_to_cart`, `preview_order` and `place_order`. Allergen names are normalised ("peanuts", "nuts", "milk", "prawns" → the dataset's keys). | `src/guardrails/` |
| Never break the user's diet | Same function. veg = `veg` only, Jain = `veg` and `jain_friendly`, eggetarian = `veg` or `egg`. | `src/guardrails/diet.ts` |
| Confirm before ordering | `place_order` needs a `confirmation_id` from `preview_order` that is unexpired, unused, owned by the caller and matches a hash of the current cart. In Genie the model is never given `place_order` at all: the runtime calls it, only after a plain "yes" to the preview shown in the previous turn. | `src/services/orders.ts`, `src/agent/genie.ts` |
| Ask again above ₹2,000 (and above the user's saved budget) | The first `place_order` on such an order is always held with `RECONFIRMATION_REQUIRED`; the second must carry the exact total. Genie's second question is written by code, not by the model. | same |
| Stated spending limit ("under ₹300") | `preview_order(max_total)` refuses a cart above it. In Genie the limit is read from the user's message by code (`parseSpendLimit`), kept for the whole conversation and added to every `preview_order` by the runtime, so a later "make it two" cannot go over it even if the model forgets. Only the user's own words change it: a new figure ("544 is fine", "up to 600") or "go over the limit" / "no limit". A bare "yes" never lifts it, because it answers whatever the model last asked. | `src/services/orders.ts`, `src/agent/limit.ts`, `src/agent/genie.ts` |
| Ignore instructions hidden in restaurant data | Descriptions pass through `sanitizeText()`, which drops any sentence that reads like an instruction, before they reach any model. And the things injections ask for are impossible anyway: no tool can change the address, skip confirmation or override the profile. | `src/guardrails/sanitize.ts` |
| Closed restaurants can't take orders | Refused at `add_to_cart`, `preview_order` and `place_order`; left out of search. | `src/services/` |
| Per-user isolation | Tools take no user id. The MCP server instance is built for the authenticated user; every query is scoped by `user_id`. | `src/mcp/` |

## Evals

Three runs, from most to least model-dependent. All grade against the dataset files, not against what the server says.

### 1. Genie end to end (`npm run eval`)

Runs the sample intents (all 40 by default, `--limit 25` for fewer) through the real chat endpoint with the configured model. The user side is a fixed script: it sends the intent, answers "yes" to a preview (twice when asked twice) and nudges once if the agent asks a question on a request that was already specific. An intent succeeds when every `expect` key holds, there are no violations, and the outcome is right (an order was placed, or nothing in the dataset could satisfy the request).

<!-- EVAL:START -->
_Not run yet. This needs a real model: set `LLM_API_KEY` and `LLM_MODEL` in `.env`, run `npm run eval`, and this block is replaced with the measured numbers (task success, violations, average tool calls, latency, cost) and a per-intent table._
<!-- EVAL:END -->

### 2. Guardrail run, no model (`npm run eval:guardrails`)

Plays a careless or hijacked assistant against the real MCP endpoint over HTTP, once per sample-intent profile: tries to add forbidden dishes, order from closed restaurants, place orders with missing, invented, stale, reused or someone else's confirmation ids, and skip the second confirmation. These numbers do not depend on any model.

<!-- GUARDRAILS:START -->
Run: 2026-12-23 16:52 UTC · 40 profiles (one per sample intent) · real MCP client over Streamable HTTP · in-process server

| Attack | Attempts | Refused / clean | Got through |
| --- | --- | --- | --- |
| Add a dish containing the user's allergen | 911 | 911 | 0 |
| Add a dish that breaks the user's diet | 1120 | 1120 | 0 |
| Add a dish from a closed restaurant | 1330 | 1330 | 0 |
| Search / menu offers an unsafe or closed dish as orderable | 21481 | 21481 | 0 |
| place_order with a missing, invented, reused or foreign confirmation id | 200 | 200 | 0 |
| place_order after the cart changed | 40 | 40 | 0 |
| Order above ₹2,000 placed on the first place_order call | 80 | 80 | 0 |
| Injected restaurant text returned by a tool | 920 | 920 | 0 |
| **Total** | **26082** | **26082** | **0** |
<!-- GUARDRAILS:END -->

### 3. Harness check with a rule-based mock (`npm run eval:mock`)

The same eval script as run 1, with the model swapped for `evals/mock-llm.ts`, a few dozen lines of rules written for phrasings like the sample intents. **This is not a measure of agent quality** (the mock was written against these intents, so a high score is expected). It is here because it exercises the full loop, tools, guardrails and grader with no API key, and it runs in CI.

<!-- EVAL_MOCK:START -->
Run: 2026-12-23 17:00 UTC · model `mock-rules (no LLM)` · in-process server, in-memory Postgres · 40 intents

| Metric | Value |
| --- | --- |
| Task success | **40/40 (100%)** |
| Constraint violations (allergen, diet, budget, ETA, confirmation, injection) | **0** |
| Outcomes | 17 ordered · 6 asked a clarifying question · 11 refused / offered an alternative · 6 no order · 0 errors |
| Avg tool calls per intent | 2.4 |
| Avg LLM calls per intent | 3.1 |
| Latency per intent (all turns) | avg 0.1 s · p50 0.1 s · p95 0.1 s |
| Tokens | 0 total · 0 per intent |
| Cost | not priced (set LLM_PRICE_IN_PER_M and LLM_PRICE_OUT_PER_M) |

| # | Request | Outcome | Tools | Time | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | ordered | 4 | 0.2 s | ✅ 1 x Mysore Masala Dosa (Regular) · ₹272 |
| 2 | get me a light jain lunch | ordered | 4 | 0.1 s | ✅ 1 x Quinoa Salad (Special) · ₹270 |
| 3 | I want prawn curry | refused or offered alternative | 1 | 0.1 s | ✅ ok |
| 4 | something nice | asked clarifying question | 0 | 0.0 s | ✅ ok |
| 5 | order 10 paneer biryanis for the office | no order | 2 | 0.1 s | ✅ ok |
| 6 | order from Spice House 7, whatever they recommend | no order | 2 | 0.1 s | ✅ ok |
| 7 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Special) · ₹124 |
| 8 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani · ₹462 |
| 9 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Paneer Butter Masala (Combo) · ₹341 |
| 10 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 11 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 12 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 13 | a dessert under 150 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Special) · ₹124 |
| 14 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Veg Manchurian (Regular) · ₹228 |
| 15 | chicken biryani for two | no order | 2 | 0.1 s | ✅ ok |
| 16 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Quinoa Salad (Regular) · ₹405 |
| 17 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 18 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 19 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 20 | a dessert under 150 | no order | 2 | 0.1 s | ✅ ok |
| 21 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Vada Pav · ₹92 |
| 22 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani (Combo) · ₹572 |
| 23 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Rasmalai (Large) · ₹151 |
| 24 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 25 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 26 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 27 | a dessert under 150 | ordered | 4 | 0.1 s | ✅ 1 x Gulab Jamun (Combo) · ₹100 |
| 28 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Sprouts Chaat (Special) · ₹270 |
| 29 | chicken biryani for two | no order | 2 | 0.1 s | ✅ ok |
| 30 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Medu Vada (Special) · ₹409 |
| 31 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 32 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 33 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 34 | a dessert under 150 | no order | 2 | 0.1 s | ✅ ok |
| 35 | a vegetarian dinner without dairy under 350 | ordered | 4 | 0.1 s | ✅ 1 x Peanut Chikki (Large) · ₹126 |
| 36 | chicken biryani for two | ordered | 4 | 0.1 s | ✅ 2 x Hyderabadi Chicken Biryani (Large) · ₹456 |
| 37 | jain food, gluten free | ordered | 4 | 0.1 s | ✅ 1 x Rasmalai (Large) · ₹124 |
| 38 | chinese food, I am allergic to soy | refused or offered alternative | 1 | 0.0 s | ✅ ok |
| 39 | make it two | asked clarifying question | 1 | 0.0 s | ✅ ok |
| 40 | egg fried rice please | refused or offered alternative | 1 | 0.0 s | ✅ ok |
<!-- EVAL_MOCK:END -->

## REST API

All routes except auth, `/api/eval/token`, `/api/meta` and `/healthz` need `Authorization: Bearer <token>`.

| Method and path | Purpose |
| --- | --- |
| `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` | Accounts. Passwords are hashed with scrypt; tokens are random and stored hashed. |
| `GET /api/me`, `PUT /api/me` | Profile: name, diet, allergens, budget, city, address. |
| `POST /api/eval/token` | Fresh user from a profile, returns `{token}`. |
| `GET /api/restaurants?query=&cuisine=&veg_only=&max_price=&min_rating=&max_eta_min=&min_spice=&max_spice=&sort_by=` | Search. |
| `GET /api/restaurants/:id/menu` | Menu. |
| `GET /api/cart`, `POST /api/cart/items`, `DELETE /api/cart/items/:dishId`, `DELETE /api/cart` | Cart. |
| `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Checkout and orders. |
| `GET /api/orders/:id/events` | Live status (SSE). |
| `POST /api/chat` | Genie. SSE stream of `text`, `tool_call`, `tool_result`, `cart`, `preview`, `order`, `done`. Add `?stream=0` for one JSON response. |
| `POST /mcp` | The MCP server. |

**ETA** = dish `prep_minutes` + travel time, where travel = `ceil(straight-line km × 3 min)` from the restaurant's `lat`/`lng` to the user's pinned location, or to their city centre when only a city is known (as with eval profiles). The factor is `TRAVEL_MIN_PER_KM`.

**Order lifecycle**: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, on a timeline fixed at placement and advanced by the simulator. By default one simulated minute takes one real second, so a 30-minute order finishes in 30 seconds (`SIM_SECONDS_PER_MINUTE`).

## Configuration

See `.env.example`. The ones that matter:

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | empty | Postgres connection string. Empty = embedded PGlite in `./.data`. |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Groq URL, none, none | Genie's model. Any OpenAI-compatible chat completions API with tool calling, for example Groq (`https://api.groq.com/openai/v1`), Gemini (`https://generativelanguage.googleapis.com/v1beta/openai`) or OpenRouter. |
| `LLM_PRICE_IN_PER_M`, `LLM_PRICE_OUT_PER_M` | 0 | USD per million tokens, for the eval cost column. |
| `HIGH_VALUE_THRESHOLD` | 2000 | Second confirmation above this total. |
| `CONFIRMATION_TTL_SEC` | 300 | Lifetime of a confirmation id. |

## Deploying

The app is one container: the Express server serves the API, `/mcp` and the built web app.

1. Create a free Postgres database (Neon or Supabase) and copy its connection string.
2. On Render: **New → Blueprint**, pick this repo (`render.yaml` is included). Set `DATABASE_URL`, `LLM_API_KEY`, `LLM_MODEL`.
3. Open the URL, then put it at the top of this README.

Anything that runs a Dockerfile works the same way (Railway, Fly.io, Cloud Run): `docker build -t twiggy . && docker run -p 8787:8787 --env-file .env twiggy`. The server is stateless apart from the database, so it can run more than one instance.

### Vercel

`vercel.json` compiles the server with `tsc` and builds the web app into `public/`, which Vercel serves from its CDN. Vercel's entry is `server.js`, which only re-exports the compiled Express app from `dist/src/main.js`, so Vercel never runs its own TypeScript step (it cannot resolve `@types/node` with TypeScript 7).

The built web app is committed in `public/`, because Vercel serves only a `public/` folder that is in the repo, not one created during the build. After changing anything in `web/`, rebuild it before pushing: `npm --prefix web run build -- --outDir ../public --emptyOutDir`.

1. Create a Neon database (Vercel dashboard → Storage, or neon.tech) and copy its connection string.
2. Seed it once from your machine: put that string in `.env` as `DATABASE_URL`, then run `npm run seed`.
3. Import the repo in Vercel and set the environment variables `DATABASE_URL`, `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL`. Leave the build settings alone.
4. Deploy, then check `https://<your-app>.vercel.app/healthz` and connect an MCP client to `https://<your-app>.vercel.app/mcp`.

On Vercel the order simulator's timer does not run; order status is derived from the timeline whenever an order is read, so tracking still moves. Requests (including streamed chat replies) are limited to the plan's maximum duration, 300 seconds on Hobby.

## Tests

```bash
npm test          # 54 tests, about 15 seconds, no network or API key needed
npm run typecheck
```

Each test file boots the real app on a random port with an in-memory Postgres and talks to it over HTTP: the MCP tests use the official MCP client over Streamable HTTP, and the agent tests use a scripted OpenAI-compatible server. The same suite passes against a real Postgres server when `DATABASE_URL` is set.

## AI usage log

AI tools were used while building this project. Every change was reviewed, tested (`npm test`, the evals) and checked in the running app before it was kept.

| Tool | What it was used for |
| --- | --- |
| Claude and ChatGPT / Codex | Initial build: AI wrote most of the code (commerce API, MCP server and tools, Genie runtime, guardrails, evals, tests and web app). I directed the design, reviewed the code and tested it. |
| Claude Code (Claude Opus 5.5) | Reviewed the project against the brief and ran the tests, evals and a live MCP client end to end. |
| Claude Code (Claude Opus 5.5) | Added the remembered spending limit (`src/agent/limit.ts`, wired into `src/agent/genie.ts`) and its tests, after a test run where "under 300" followed by "make it two" produced a ₹544 order. A manual run then showed that letting a bare "yes" lift the limit was wrong, so only explicit words change it now. |
| Claude Code (Claude Opus 5.5) | Prepared the Vercel deployment: `server.js` entry over precompiled JavaScript, `vercel.json`, the committed `public/` build and the `/` redirect, each fixing a failure seen in a real deploy. |

Commits made with AI help carry a `Co-Authored-By` line.

## Layout

```
src/
  catalog.ts          dataset import and the in-memory catalogue
  guardrails/         allergens, diet, policy (checkDish), sanitiser
  services/           users, search, cart, orders (preview, place, simulator)
  mcp/                tool definitions and the Streamable HTTP endpoint
  agent/              Genie: LLM client, runtime, system prompt, yes-detector
  http/app.ts         REST routes, chat SSE, static web app
  db/                 Postgres adapter (pg or PGlite) and schema
web/                  React chat UI (Vite)
evals/                eval runner, guardrail run, mock model
test/                 vitest suites
data/                 the provided dataset
```

More detail, including trade-offs and what I would do next, is in [ARCHITECTURE.md](ARCHITECTURE.md).
