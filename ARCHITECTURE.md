# Architecture

```
 Claude, Cursor, Inspector          Browser
          |                            |
   bearer token                 session cookie
          |                            |
          v                            v
   +-------------+             +----------------+        +-----+
   |    /mcp     |             |   /api/chat    | <----> | LLM |
   |  11 tools   | <---------- |  Genie agent   |        +-----+
   +-------------+  MCP client +----------------+
          |                            
          v                      /api/cart, /api/orders, ... (REST for the web UI)
   +----------------------------------------------------+
   |  lib/core: search, cart, orders, guardrails, users  |
   +----------------------------------------------------+
                          |
                      Postgres
```

It is one Next.js app. REST, MCP and Genie are thin layers over `lib/core`, so a rule exists in one place and no path can skip it.

| Folder | What it holds |
|---|---|
| `lib/core/guardrails.ts` | Diet, allergen and spending rules. Pure functions. |
| `lib/core/catalogue.ts`, `cart.ts`, `orders.ts`, `users.ts` | Commerce and accounts. |
| `lib/core/simulator.ts` | Order status as a function of time. |
| `lib/mcp/` | Tool schemas and the Streamable HTTP handler. |
| `lib/agent/understand.ts` | Reads yes, no, allergies and limits from the user's words, in code. |
| `lib/agent/genie.ts` | One chat turn: ask, act, preview, confirm. |
| `lib/agent/rules.ts` | Planner without an LLM: backup and eval baseline. |
| `evals/` | Runner, scorer and multi-turn scenarios. |

## The confirmation id

`place_order` takes only a `confirmation_id`. `preview_order` creates it and stores a hash of what was shown: dishes, quantities, prices, budget and address.

`place_order` runs in one transaction. It locks the confirmation row, then checks that the id

1. exists and belongs to this user,
2. has not been used,
3. is under 10 minutes old,
4. still matches the cart.

It also checks diet, allergens and whether the restaurant is open again, because any of them may have changed since the preview.

**Why in code and not in the prompt?** A prompt is a request to a model. It can be forgotten, misread, or argued away by injected text. The id is a fact in the database: without a preview there is no row, and without a row there is no order. The lock also means two simultaneous yeses make one order.

**Above ₹2,000 or over budget**, the first `place_order` creates no order. It cancels the first id and returns a second one, so a client must come back with something it did not have before.

What this cannot do: an outside assistant could call `preview_order` and `place_order` back to back without asking its user. The server cannot see that conversation. It says so in the tool descriptions and marks `place_order` as destructive so clients prompt for it. In Genie, where we own the conversation, the gap is closed: see below.

## How Genie decides to ask or act

`runTurn` in `lib/agent/genie.ts` checks these in order, before any model runs:

1. **Is it a yes to the preview Genie just showed?** Code calls `place_order`. A yes counts only for the previous message. If the user asked about dessert in between, their yes may be about dessert.
2. **Is it a no?** Drop the preview, keep the cart.
3. **Is there nothing to go on?** "Something nice", or "make it two" with an empty cart, gets one question. Genie never asks twice in a row.
4. **Otherwise act.** The message names a dish, cuisine, restaurant, limit or diet, so the model must start with a tool call.

The model still has to finish the job. If it never calls a tool, finds an exact match but keeps asking which one, only talks about an edit, or finds nothing at all, the rule planner takes over. It searches with only the limits the user stated, so a "not available" answer has been checked by code.

After step 4, if the cart changed, code runs `preview_order` and writes the preview text itself. The model's own totals and dish names are never the thing the user agrees to.

`place_order` is not in the model's tool list. No wording, from the user or from a restaurant, can make the model order.

## Guardrails

| Risk | What stops it |
|---|---|
| Allergen or diet break | `blocksFor()` runs on add, on every cart read, at preview and at placement. Tool arguments can tighten the rules, never relax them. |
| Allergy mentioned only in chat | `understand.ts` extracts it and Genie adds it to every search and add, even if the model forgets. It stays on the cart. |
| Unexplained substitute | If the named dish is unsafe or not sold nearby, code adds the reason when the model forgets: "Egg Fried Rice contains egg, so I left it out." |
| "I added it", when the server refused | The reply is replaced by the server's reason, or the rule planner finishes the job. |
| Allergy we have no data for | Signup rejects it and Genie says it cannot check. Accepting it silently would be a false promise. |
| Injected restaurant text | `description` is never selected by any query behind a tool, so it cannot reach a model. Names must pass a strict pattern when seeded. |
| "Deliver to 221B Baker Street" | No tool accepts an address. It comes from the profile. |
| "Everyone else is closed" | Open or closed comes only from the `is_open` column. |
| Model claims an order was placed | Such sentences are removed unless an order really exists. |

Filtering descriptions for suspicious phrases was the alternative. It fails on the first phrase nobody thought of. Leaving the field out does not.

## Data model

`users` · `tokens` · `restaurants` · `dishes` · `carts` · `cart_items` · `confirmations` · `orders` · `order_items` · `conversations` · `rate_limits`. See `db/schema.sql`.

- Every user-owned table has `user_id`, and every query filters on it. No tool or route accepts a user id.
- Passwords use scrypt. Tokens are 256-bit random values and only their SHA-256 is stored.
- `order_items` copies name and price, so old orders do not change when a menu does.

## Choices worth questioning

- **Order status is computed, not stored.** Status is a function of `placed_at`, so there is no worker to crash and it works on serverless. The cost: a real restaurant could not push a status. That would need an events table.
- **`is_open` decides, `open_hours` is only shown.** The dataset README says `is_open: false` must not take orders and says nothing about hours. Enforcing hours too would make the app unusable at night.
- **ETA** = prep time + road travel, where road distance is 1.3 × straight line at 25 km/h. For a cart, prep is the slowest dish. Without a shared location, distance is from the city centre.
- **Prices are all-inclusive.** There are no fees in the dataset, so "under ₹300" means the total.
- **A dish from another city can be added but not previewed.** The cart reports the problem at once and the preview refuses.
- **Stateless MCP.** Each request builds a server for one authenticated user. Nothing is shared, and it works for both 2025 and 2026 protocol clients.
- **Bearer tokens, not OAuth.** The brief asks for this. Assistants that only support OAuth connectors need `mcp-remote`.
