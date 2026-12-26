# Architecture

~~~mermaid
flowchart LR
  Browser[Genie web app] -->|Session cookie / SSE| API[Express API]
  External[External MCP client] -->|Bearer /mcp| HTTP[Streamable HTTP transport]
  API --> Agent[Genie planner]
  Agent -->|MCP in-memory transport| SDK[Official MCP server]
  HTTP --> SDK
  SDK --> Tools[Typed tool handlers]
  API --> Tools
  Tools --> Store[Commerce and guardrails]
  Store --> DB[(SQLite users, sessions, carts, confirmations, orders)]
  Store --> Data[Supplied restaurant and dish JSON]
  Agent -. optional keyword extraction .-> Model[OpenAI compatible model]
~~~

## Boundaries

* `src/store.js` owns validation, persistence, ETA calculation and order transitions. All write paths validate diet, allergens, city and restaurant availability.
* `src/tools.js` defines Zod input and output schemas and registers the eight tools with the official MCP SDK. Remote clients use Streamable HTTP; Genie uses an in-memory MCP client connected to the same server and handlers.
* `src/agent.js` interprets the user’s request, selects safe candidates, emits tool traces, and manages clarification and confirmation state. An optional model can suggest a bounded keyword. It cannot place an order or change a profile.
* `src/server.js` handles sessions, REST, MCP, SSE and static files. `public/` contains the responsive web interface.

## Data model

| Entity | Ownership and fields |
| --- | --- |
| User | ID, unique email for registered accounts, salted scrypt password hash, profile JSON, chat state |
| Session | SHA-256 token hash, user ID, expiry |
| Cart | user ID and dish ID composite key, quantity; one restaurant per cart |
| Confirmation | random ID, user ID, cart/profile fingerprint, expiry, high total acknowledgement |
| Order | user ID, restaurant ID, item and price snapshot, total, creation time, cancellation flag |
| Catalogue | immutable supplied restaurant and dish records, indexed by original IDs |

## Checkout and safety

1. Search filters against the user profile and requested constraints. Menu availability is calculated in code.
2. Adding an item checks the dish again, including restaurant status and city. Quantity changes and profile edits invalidate confirmations.
3. Preview validates the entire cart and creates a random two minute confirmation ID tied to its contents and the user profile.
4. Genie waits for an explicit yes. Above ₹2,000 it asks for approval of the higher total, issues a new preview, and waits for a final yes.
5. Placement validates and consumes the ID in a SQLite transaction, snapshots the order, and empties the cart. A replay or another user’s ID fails.
6. Status progresses by elapsed time: PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED. Cancellation is allowed before dispatch. SSE sends status changes to the browser.

Restaurant descriptions are not returned to the agent or client. Structured catalogue fields are data only. The model receives user text only when configured, and its keyword must occur in that text. Passwords are hashed with scrypt; bearer tokens are stored as hashes. Cookies are HttpOnly and SameSite Strict, and production can mark them Secure. All cart and order queries are scoped to the authenticated user.

## Trade-offs

SQLite keeps setup simple and supports atomic checkout on a single persistent instance. Multiple replicas would need a shared database and coordinated jobs. The simulator derives status from creation time, so it continues after restarts without a worker. ETA uses Haversine distance, an assumed 18 km/h travel speed and a three minute buffer; it does not use road routing. The default city centre is calculated from catalogue coordinates. The planner is intentionally conservative and may offer a labelled alternative or ask for clarification when a dish is unavailable. It has limited language coverage without the optional model.

The public evaluator endpoint creates fresh accounts as required by the brief. A production deployment should add abuse controls, retention limits and operational monitoring. The demo does not process payments.
