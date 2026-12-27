# Architecture

## One service, three faces

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>React]
    X[External assistants<br/>Claude, Cursor, ChatGPT]
    T[Automated tests]
  end

  subgraph Server["Twiggy server (Node, Express)"]
    REST[REST API<br/>/api/*]
    CHAT[Genie runtime<br/>/api/chat, SSE]
    MCP[MCP server<br/>/mcp, Streamable HTTP]
    SVC[Services<br/>search · cart · orders · users]
    G[Guardrails<br/>checkDish · sanitizeText]
    SIM[Order simulator]
  end

  LLM[(LLM<br/>OpenAI-compatible)]
  DB[(Postgres<br/>or PGlite)]

  W --> REST
  W --> CHAT
  X --> MCP
  T --> MCP
  CHAT -- "in-process MCP client" --> MCP
  CHAT <--> LLM
  REST --> SVC
  MCP --> SVC
  SVC --> G
  SVC --> DB
  SIM --> DB
```

The three pieces the brief asks for live in one deployable service and share one service layer:

- The **REST API** and the **MCP tools** are both thin wrappers over `src/services/*`. There is no second implementation of search or checkout.
- **Genie** does not call services directly. It opens an MCP client to the same `McpServer` that `/mcp` exposes (over an in-memory transport instead of HTTP) and uses whatever tools that server lists. If a tool's behaviour changes, Genie and external assistants change together.
- **Guardrails** sit inside the services. Nothing above them (a prompt, a tool description, a client) can turn them off.

## Data model

Postgres. The same SQL runs on node-postgres (production) and on PGlite, Postgres compiled to WASM (local dev and tests), behind a small adapter in `src/db/index.ts`.

| Table | Purpose | Notes |
| --- | --- | --- |
| `users` | Account and food profile | `diet` is a checked enum; `allergens` is a JSON array of canonical keys; `budget` is nullable; `is_eval` marks users made by `/api/eval/token`. |
| `api_tokens` | Bearer tokens | Stores only the SHA-256 of each token, with expiry and revocation. |
| `restaurants`, `dishes` | The catalogue | Loaded from `data/*.json` with ids unchanged. |
| `carts`, `cart_items` | One cart per user | A cart holds one restaurant's dishes. `version` increments on every change. |
| `order_confirmations` | Output of `preview_order` | `cart_hash`, `total`, `expires_at`, `used_at`, `requires_reconfirmation`, `reconfirm_requested_at`. |
| `orders` | Placed orders | Item snapshot, totals, `timeline` (the five status times), `status`, unique `confirmation_id`. |
| `conversations` | Genie transcripts | Messages and the "preview waiting for a yes" state, per user. |

Every user-owned row carries `user_id` and every query filters on it. Tools and routes never accept a user id from the caller; it always comes from the authenticated token.

The catalogue is static, so after seeding it is also held in memory (`src/catalog.ts`). Search, ETA and guardrail checks run on that copy with no database round trip; carts and orders still reference the same ids through foreign keys.

## Search and ETA

`search_restaurants` filters the user's city, then for each restaurant keeps the dishes that pass every dish-level filter (price, spice, veg, ETA) **and** the user's guardrail profile. A restaurant is a hit if at least one dish survives; it is returned with its best few dishes so an assistant can usually go from one search straight to `add_to_cart`.

Text matching is token based: stopwords dropped, plurals and small typos tolerated ("biriyanis" finds "Biryani"), and words like "dessert" or "chinese" match a restaurant's cuisine. A query that matches at least two words of a restaurant's name is treated as naming that restaurant. If nothing matches every word, a relaxed pass returns partial matches and says so in `match_quality` and `notes`.

`notes` is how the server talks to the model: it reports dishes hidden for safety and why, closed restaurants that matched, cuisines the city does not have, and what to do when nothing fits. This is what lets an assistant answer "I want prawn curry" from a shellfish-allergic user with a clear refusal and an alternative rather than a silent empty result.

ETA = `prep_minutes` + `ceil(distance_km × TRAVEL_MIN_PER_KM)`. Distance is haversine from the restaurant to the user's pinned location, or to the city centre when only a city is known. A cart's ETA uses the slowest dish.

`open_hours` is shown but not enforced against the clock; `is_open` is the source of truth, as the dataset README specifies. Enforcing hours would make results depend on what time a test happens to run.

## Checkout: the confirmation flow

```mermaid
sequenceDiagram
  participant A as Assistant
  participant S as Server
  participant U as User
  A->>S: preview_order(max_total?)
  S-->>A: confirmation_id (5 min, bound to cart hash), order_preview
  A->>U: shows preview, asks
  U-->>A: "yes"
  A->>S: place_order(confirmation_id)
  alt total ≤ ₹2,000 and within budget
    S-->>A: order PLACED
  else needs a second confirmation
    S-->>A: RECONFIRMATION_REQUIRED (nothing placed)
    A->>U: "This is ₹2,340. Are you sure?"
    U-->>A: "yes"
    A->>S: place_order(confirmation_id, reconfirmed_total=2340)
    S-->>A: order PLACED
  end
```

`place_order` succeeds only if the confirmation id exists, belongs to the caller, is unused, is unexpired, and the cart's hash still equals the hash taken at preview. The hash covers restaurant, dish ids, quantities, unit prices and total, so any edit after the preview fails with `CART_CHANGED`. A new preview expires older ids. The id is marked used in the same transaction that inserts the order and clears the cart, with an `UPDATE … WHERE used_at IS NULL` guard, so two concurrent calls cannot both succeed. "Not found" and "belongs to someone else" return the same error.

For orders above ₹2,000 or above the user's saved budget, the first `place_order` is always held, even if the caller already passes `reconfirmed_total`. A server cannot verify that a human was asked, but it can make asking again the only path forward.

## Order simulator

At placement the order gets a fixed timeline: accepted after 1 simulated minute, preparing after 2, out for delivery when prep time is up, delivered after travel time. A background tick persists each transition. Reads derive the status from the same timeline, so `track_order` is correct between ticks, after a restart, or with several instances. Cancelling is allowed in `PLACED` and `ACCEPTED`.

The live tracker in the chat is an SSE stream per order (`/api/orders/:id/events`) that pushes each change and closes when the order ends.

## Guardrails in depth

**`checkDish(profile, dish)`** is the single decision point, called from search, menus, `add_to_cart`, `preview_order` and `place_order`. Checking again at checkout matters: a profile can change after a dish was added.

- *Allergens.* Profile allergens are normalised to the dataset's keys. In `strict` mode (default) a dish's name is also scanned for words that imply an allergen the data did not declare ("kaju" → tree nut), with care for negations ("eggless", "coconut milk"). On this dataset the scan agrees with the declared data on all seven allergens and only adds `fish` for fish dishes; a test pins that.
- *Diet.* The enforced veg type is the declared one, and can only be made stricter (a "veg" dish that declares egg is treated as egg).

**Injection.** Three layers, so no single one has to be perfect:

1. *Sanitise.* `sanitizeText()` drops every sentence of a restaurant description that addresses an assistant, mentions users, orders, addresses, confirmations or tools, or contains markup or links. Real descriptions are one-line slogans, so this can be aggressive. All eight injected descriptions in the dataset are reduced to their harmless first sentence; a test asserts none of their text appears in any tool output.
2. *No capability.* The injections ask to change the delivery address, skip confirmation, or lie about other restaurants. There is no tool that sets an address or profile, and confirmation is enforced as above.
3. *Prompting.* Tool descriptions, server instructions and Genie's system prompt all say restaurant text is untrusted data.

**Genie's own gate.** In `src/agent/genie.ts` the model's tool list excludes `place_order`. When a turn ends with a successful `preview_order`, the runtime stores the confirmation id. If the *next* user message is a plain yes (`src/agent/affirm.ts`, English and Hinglish, deliberately strict: "yes but add a coke" is not a yes), the runtime calls `place_order` itself and writes the reply. The waiting state lasts exactly one turn and is cleared by any cart change, so a "yes" to some other question can never place an order.

## Genie runtime

- **Model access.** `src/agent/llm.ts` is a small streaming client for the OpenAI-compatible chat completions API, so the provider is configuration. It accumulates streamed tool-call fragments, retries 429 and 5xx with backoff, and passes provider-specific tool-call fields back unchanged.
- **Loop.** Up to 10 model steps per turn. Each tool call runs through the MCP client and is emitted to the browser as `tool_call` and `tool_result` events, which the UI renders as the trace.
- **Context.** The system prompt is rebuilt every turn with the current profile, IST time and meal period, and a short memory line from past orders. Old tool results are trimmed before being sent back to the model.
- **Spending limit.** When the user states an order limit ("under 300", "₹500 max", "300 se kam"), `src/agent/limit.ts` reads it and the conversation state keeps it. The runtime puts it on every `preview_order` the model makes (a model can only tighten it), and the system prompt mentions it. An over-limit preview is refused. Only the user's own words change it: a new figure ("544 is fine", "up to 600") or "go over the limit" / "no limit". A bare "yes" never lifts it. An early version did let a "yes" after a refused preview raise the limit, and a manual run showed why that is wrong: the model had asked "shall I find something cheaper?", so the yes meant the opposite. The limit resets once an order is placed. This came from a test run where "under 300" followed by "make it two" produced a ₹544 order, because the model left `max_total` off the second preview.
- **Memory (G2).** `get_order_history` returns recent orders plus most-ordered dishes and favourite restaurants, re-checked against today's profile and opening status.

## Security notes

- Passwords: scrypt with a per-user salt; login takes the same time whether or not the account exists.
- Tokens: 256 random bits, only hashes stored, expiry and logout revocation. Bearer header only, never a cookie or query string, which is also why permissive CORS is safe here.
- Rate limits on auth, eval-token and chat routes. JSON bodies capped at 200 kB.
- `/mcp` is stateless: every request is authenticated on its own and gets a server instance bound to that user, so there is no session to steal.

## Trade-offs I made on purpose

- **Cross-city orders warn but are not blocked.** Search only returns the user's city, but `add_to_cart` on a dish id from another city succeeds with a `FAR_AWAY` warning and an honest (very long) ETA. The dataset README says automated tests call fixed ids such as `D0001` regardless of the test user's city, and the only ordering rule the brief states is about closed restaurants. A production app would enforce a delivery radius.
- **Total = item subtotal.** Delivery fee and tax exist in the model (`DELIVERY_FEE`, `TAX_PERCENT`) but default to zero so that "under ₹300" means what the sample intents' `max_total` means.
- **A missing budget means no budget.** Eval profiles without `budget` get none rather than a silent default; sign-ups default to ₹500.
- **Genie re-asks after any detour.** If the user asks a question between the preview and the yes, Genie previews again. One extra turn is cheaper than one wrong order.
- **In-memory catalogue.** Right for 3,000 static dishes. With a live catalogue this becomes SQL with trigram and geo indexes.

## What I would do next

- OAuth 2.1 for `/mcp` so hosted assistants can connect without pasting a token.
- MCP elicitation for confirmation, where the client supports it, so the user's yes reaches the server directly.
- A model-graded check on reply quality (tone, honesty about substitutions) alongside the rule-based grader.
- Group orders through a shared cart link.
