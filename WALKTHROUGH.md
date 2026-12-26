# Walkthrough notes

## Follow a request

1. Open `src/agent.js` and follow `parseRequest`, the clarification branches and the candidate selection loop. Genie asks when food is unspecified or a quantity edit is ambiguous. It previews after a safe match and waits for an explicit yes.
2. Follow `tool` into the in-memory MCP client, then `src/tools.js` into the shared handlers. The remote HTTP endpoint exposes the same schemas and handlers.
3. In `src/store.js`, follow `preview` and `place`. The random confirmation ID is scoped to the user and a cart/profile fingerprint, expires after two minutes and is consumed on placement. This prevents stale, replayed and cross-user checkout.
4. Follow `safeDish`, `validateDish` and `checkedCart` for the rules enforced even if a client skips the agent. Descriptions never enter tool responses.

## Evaluation example

The first evaluation could not find spicy food under the requested ETA because a single restaurant was used as the default address coordinates. The default now uses the city’s dataset centre. Some cities have no matching dessert within ₹150, so the final report still records two failures. Three other requests received labelled alternatives. Read `reports/evaluation.json` for the per-intent results.

## Try it

Ask for a spicy vegetarian meal, change the quantity, ask for a less spicy swap, then confirm. If the quantity exceeds the stated budget, Genie asks for a new limit. For a total over ₹2,000, it asks for approval of the higher amount before the final confirmation.
