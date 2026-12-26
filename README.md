# Twiggy Genie

Live app — https://twiggy-genie.kumarbabu9041.workers.dev

A food ordering concierge for the India AI Open Round 2 build brief. The app includes a commerce API, an authenticated Streamable HTTP MCP server, and a web agent that calls the same MCP tools through the official SDK.

## Run locally

Requirements: Node.js 22.13 or newer and npm. Node 24 is used in the deployment configuration.

~~~sh
npm ci
npm start
~~~

Open http://localhost:3000. The browser creates an isolated guest session automatically. Use the account menu to register, sign in, edit your diet, allergens, budget, city and delivery address. Optional coordinates control travel estimates; without them the app uses the city’s dataset centre. It does not geocode addresses.

For a reproducible local test login:

~~~sh
npm run seed:demo
~~~

Email: `demo@twiggy.local` · Password: `TwiggyDemo2026!`. This is a public local demo credential; do not use it for a real account. A fresh guest or evaluator token is better for independent sessions.

Try “Find spicy vegetarian food under ₹300”, then “make it two”, “swap it for something less spicy” and “yes”. The basket and tool trace update as Genie works. A high total requires a second approval before the final yes.

## MCP client

The endpoint is `POST /mcp` using Streamable HTTP and a bearer token. Create an isolated test user:

~~~powershell
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 } | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri 'http://localhost:3000/api/eval/token' -ContentType 'application/json' -Body $profile).token
~~~

For a client that supports remote MCP servers, configure its URL and authorization header (replace the host and token):

~~~json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer YOUR_TEST_TOKEN" }
    }
  }
}
~~~

Use the deployed HTTPS host for a remote client. The SDK integration test connects to the real HTTP endpoint and checks tool discovery and calls. The server is stateless at the transport layer; carts and orders live in SQLite.

| Tool | Main input | Result |
| --- | --- | --- |
| `search_restaurants` | optional city, cuisine, price, rating, ETA and spice filters | safe restaurants |
| `get_menu` | `restaurant_id` | menu with availability and ETA |
| `add_to_cart` | `dish_id`, optional `quantity` | cart; `set_quantity` edits, `replace_dish_id` swaps |
| `view_cart` | none | current cart |
| `preview_order` | optional `acknowledge_high_total` | cart, confirmation ID and expiry |
| `place_order` | `confirmation_id` | order |
| `track_order` | `order_id` | current status |
| `cancel_order` | `order_id` | cancelled order |

The confirmation ID is bound to the user, exact cart and profile, expires after two minutes, and is consumed on placement. For totals above ₹2,000, ask the user again before obtaining a preview with `acknowledge_high_total: true`. Ask for the final order confirmation after showing the preview.

## API and data

The REST API also exposes `/api/auth/signup`, `/api/auth/login`, `/api/auth/logout`, `/api/me`, `/api/profile`, `/api/commerce/:tool`, `/api/cart`, `/api/orders`, `/api/chat` and `/api/orders/:id/events`. Chat and order events use SSE. See [ARCHITECTURE.md](ARCHITECTURE.md) for data ownership and trade-offs.

The supplied dataset is in `data/twiggy_genie_v1/`: 120 restaurants, 3,000 dishes and 40 intents. Original IDs are preserved. Restaurant descriptions are never treated as instructions and are omitted from tool responses.

## Evaluation

~~~sh
npm test
npm run eval
~~~

The evaluation starts an isolated HTTP server with an in-memory database, creates one profile per intent, sends chat turns over HTTP, and confirms eligible previews. Set `BASE_URL` to evaluate a running deployment. It writes `reports/evaluation.json`; failures produce a nonzero exit code.

The latest recorded run is in [reports/evaluation.json](reports/evaluation.json). The script reports expected behavior success, strict task success, violations, alternatives, mean tool calls, wall latency and estimated model cost. A safe alternative counts toward expected behavior but not strict task success. Latency includes HTTP and streamed reply delays. With no model configured, model cost is $0.

| Recorded metric | Result |
| --- | --- |
| Expected behavior | 38 / 40 |
| Strict task success | 35 / 40 |
| Constraint violations | 0 |
| Labelled alternatives | 3 |
| Mean tool calls | 3.73 |
| Mean latency | 110 ms |
| Estimated model cost | $0 (local planner) |

Two sample requests for dessert under ₹150 could not be fulfilled in the requested city (IDs 20 and 34). Genie returned no match rather than exceeding the budget or ignoring allergens. IDs 5, 15 and 29 received clearly labelled alternatives because the exact dish was unavailable. The first evaluation exposed overly narrow cuisine matching and a poor default location; the matcher now searches dish names across cuisines and uses the city centre for ETA.

## Optional model

The default planner runs locally and deterministically. To enable model assisted keyword extraction, set `LLM_BASE_URL` (an OpenAI compatible base URL ending in `/v1`), `LLM_API_KEY` and `LLM_MODEL`. The model uses a typed function call to suggest a keyword present in the user message; the planner and commerce rules still decide what can be added or ordered. Set `LLM_INPUT_USD_PER_M` and `LLM_OUTPUT_USD_PER_M` to the provider’s rates for cost estimates. Model errors fall back to the local planner. Enabling the model sends user chat text to that provider.

Copy `.env.example` to `.env` for local configuration. Load it with `node --env-file=.env src/server.js` or set environment variables in your shell. Never commit secrets.

## Deployment

### Cloudflare Workers

The Cloudflare deployment uses a SQLite-backed Durable Object for persistent accounts, carts and orders. Static files are served through Workers Assets. The Worker exposes the same API and MCP endpoint.

~~~sh
npx wrangler login --device
npx wrangler deploy
~~~

Wrangler runs `cloudflare/build.mjs` before bundling. For local development, use `npx wrangler dev`. The generated files are ignored by Git. The deployment requires a Cloudflare account with Durable Objects enabled. One Durable Object owns the database to keep checkout atomic and email addresses unique.

### Render

The included `render.yaml` describes a single Node web service with a persistent disk at `var/`. Connect the public repository to Render as a Blueprint and deploy. Set `SECURE_COOKIES=1` and `TRUST_PROXY=1` behind the HTTPS proxy. Keep the disk attached and the service at one instance. Alternatively build the Dockerfile and mount a writable persistent volume at `/app/var`.

SQLite requires a persistent filesystem; ephemeral serverless deployments will lose users and orders. Configure the platform to keep the service running through the evaluation period. After deployment, check `/health`, create a token, connect an MCP client and try the web app in a private browser window. Record the public repository and live URLs in the submission form.

## Feature status

| Area | Status |
| --- | --- |
| M1 Auth and profile | Implemented: password hashing, sessions, per-user data |
| M2 Commerce | Implemented: filters, distance ETA, cart, order simulator and cancellation |
| M3 MCP | Implemented: eight typed tools, bearer auth, expiring checkout |
| M4 Genie | Implemented: multi-turn edits, clarification, preview and confirmation |
| M5 Guardrails | Implemented: diet, allergens, closed stores, high totals and untrusted data |
| M6 Evaluation | 40 intents, HTTP runner and recorded results |
| G1–G3 | SSE replies, tool trace and live order tracking; preference memory is not implemented |
| Bonus | No bonus feature claimed |

## AI usage log

Codex assisted with implementation, UI, documentation and debugging. The integration suite and evaluation were run locally. Review the source and the recorded failures before the walkthrough; the checkout, guardrail and planner code are in `src/store.js`, `src/tools.js` and `src/agent.js`.
