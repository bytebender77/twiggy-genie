# Twiggy Genie

Order food by saying what you want, from Twiggy's own chat or from any assistant that speaks MCP.

> "Something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."

Genie finds it, shows the total and waits for your yes. Diet, allergies and spending limits are enforced by the server, not by the prompt.

**Live app:** LIVE_URL · **MCP endpoint:** `LIVE_URL/mcp` · **How it works:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Get a test token

```bash
curl -X POST LIVE_URL/api/eval/token -H 'content-type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

This creates a new user with that profile and returns `{"token": "twg_..."}`. For a token tied to your own account, sign in and choose **Use in Claude or Cursor**.

## Connect an MCP client

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli LIVE_URL/mcp --transport http --header "Authorization: Bearer TOKEN" --method tools/list
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "LIVE_URL/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "LIVE_URL/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
  "env": { "TWIGGY_AUTH": "Bearer TOKEN" }
} } }
```

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds open restaurants and dishes that are safe for the user. Filters: text, cuisine, veg, price, rating, ETA, spice, allergens. |
| `get_menu` | Full menu. Unsafe dishes are flagged with the reason. |
| `add_to_cart`, `update_cart_item`, `clear_cart`, `view_cart` | Cart. Unsafe dishes and closed restaurants are refused. |
| `preview_order` | Returns the summary and a `confirmation_id`: single use, 10 minutes. |
| `place_order` | Needs that id. Above ₹2,000 or over budget, the first call orders nothing and returns a second id to confirm again. |
| `track_order`, `cancel_order` | Status, and cancelling until the kitchen starts. |
| `get_usual` | The user's most ordered dishes. |

## Run it locally

Needs Node 20.9 or newer. No database to install: without `DATABASE_URL` it uses an embedded Postgres.

```bash
npm install
npm run dev
```

Without an LLM key, Genie uses its rule-based planner. To add a model, copy `.env.example` to `.env.local` and fill in the `LLM_` lines.

| Command | |
|---|---|
| `npm test` | 92 tests. Set `TEST_DATABASE_URL` to run them on a real Postgres server. |
| `npm run eval` | All 40 intents plus multi-turn scenarios with your LLM. |
| `npm run eval -- --rules` | The same without an LLM. |
| `npm run chat -- '{"diet":"veg","city":"Pune"}' 'kadai paneer' 'make it two'` | Talk to Genie in the terminal and see each tool call. |
| `npm run mcp:smoke -- LIVE_URL` | Checks a deployed server from outside. |

## Deploy

1. Import the repo in Vercel.
2. In the project's **Storage** tab, add Neon Postgres. It sets `DATABASE_URL`.
3. Redeploy. The build creates the tables and loads the dataset.

On Vercel, Genie uses AI Gateway with the deployment's own identity, so there is no key to store. To use another provider, set the `LLM_` variables.

## Evals

`npm run eval` plays each of the 40 dataset intents as a full conversation: user, Genie, MCP server, database, then "yes". It also plays 9 multi-turn scenarios, such as edits, a late allergy, Hinglish, and saying no. A task fails if a dish breaks the user's diet, allergens or limits, if anything is ordered before a yes, or if Genie swaps the dish without saying so. The scorer checks dishes against the raw dataset, not against what the app says about them.

| | Rules only, no LLM |
|---|---|
| Intents passed | 40 / 40 |
| Multi-turn passed | 9 / 9 |
| Constraint violations | 0 |
| Average tool calls | 3.2 |
| Time to the first full reply, p50 / p95 | 58 / 204 ms |
| Cost per task | $0 |

The rules were written with these intents in view, so 40/40 shows that nothing regressed, not how well they handle new wording. That is the model's job.

Raw results are in [`evals/results`](evals/results).

**One failure, and what changed.** For "get me a light jain lunch", a small model came back with no dish, although one existed. The prompt already told it to search again with fewer filters, and that was not enough. Now code decides: if the model's searches all come back empty, the rule planner searches again with only the limits the user stated. "Not available" is never the model's word alone.

## Features

Core: M1 to M6 of the brief. Also:

- Streaming replies with a readable tool trace
- "My usual", learned from past orders
- Live order tracking pushed into the chat (server-sent events)
- Voice in and out, using the browser's speech engines (Chrome and Edge work best)
- Hinglish: "300 ke andar kuch teekha", "haan kar do"
- Suggestions that change with the time of day

## Known limits

- Allergens come from the dataset, which covers seven. Genie says so when asked about others, such as fish or sesame.
- Orders are simulated. A delivery takes three minutes of real time, and no money moves.
- Without a shared location, travel time is measured from the city centre.
