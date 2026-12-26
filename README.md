# Twiggy Genie

Order food by saying what you want, from Twiggy's own chat or from any assistant that speaks MCP.

> "Something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."

Genie finds it, shows the total and waits for your yes. Diet, allergies and spending limits are enforced by the server, not by the prompt.

**Live app:** https://twiggy-genie-umber-one.vercel.app · **MCP endpoint:** `https://twiggy-genie-umber-one.vercel.app/mcp` · **How it works:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Get a test token

```bash
curl -X POST https://twiggy-genie-umber-one.vercel.app/api/eval/token -H 'content-type: application/json' \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

This creates a new user with that profile and returns `{"token": "twg_..."}`. For a token tied to your own account, sign in and choose **Use in Claude or Cursor**.

## Connect an MCP client

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-umber-one.vercel.app/mcp --transport http --header "Authorization: Bearer TOKEN" --method tools/list
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-umber-one.vercel.app/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{ "mcpServers": { "twiggy": {
  "command": "npx",
  "args": ["-y", "mcp-remote", "https://twiggy-genie-umber-one.vercel.app/mcp", "--header", "Authorization:${TWIGGY_AUTH}"],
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
| `npm test` | 96 tests. Set `TEST_DATABASE_URL` to run them on a real Postgres server. |
| `npm run eval` | All 40 intents plus multi-turn scenarios with your LLM. |
| `npm run eval -- --rules` | The same without an LLM. |
| `npm run eval -- --url https://twiggy-genie-umber-one.vercel.app` | The same against a deployed app. |
| `npm run chat -- '{"diet":"veg","city":"Pune"}' 'kadai paneer' 'make it two'` | Talk to Genie in the terminal and see each tool call. |
| `npm run mcp:smoke -- https://twiggy-genie-umber-one.vercel.app` | Checks a deployed server from outside. |

## Deploy

1. Import the repo in Vercel.
2. In the project's **Storage** tab, add Neon Postgres. It sets `DATABASE_URL`.
3. Redeploy. The build creates the tables and loads the dataset.

On Vercel, Genie uses AI Gateway with the deployment's own identity, so there is no key to store. The gateway's free credit needs a card on the Vercel account. To use another provider, such as Gemini, set the `LLM_` variables instead.

## Evals

`npm run eval` plays each of the 40 dataset intents as a full conversation: user, Genie, MCP server, database, then "yes". It also plays 9 multi-turn scenarios, such as edits, a late allergy, Hinglish, and saying no. A task fails if a dish breaks the user's diet, allergens or limits, if anything is ordered before a yes, or if Genie swaps the dish without saying so. The scorer checks dishes against the raw dataset, not against what the app says about them.

| | Gemini, on the live site | Local 7B model (`qwen2.5:7b-instruct`) | Rules only, no LLM |
|---|---|---|---|
| Intents passed | 40 / 40 | 40 / 40 | 40 / 40 |
| Multi-turn passed | 9 / 9 | 9 / 9 | 9 / 9 |
| Constraint violations | 0 | 0 | 0 |
| Finished by the rule planner | 9 of 40 | 14 of 40 | all |
| Average tool calls | 3.7 | 2.8 | 3.2 |
| Time to the first full reply, p50 | 2.3 s | 22 s on a laptop | under 0.1 s |
| Time to the first full reply, p95 | 25.8 s | not usable, the laptop slept | 0.2 s |
| Cost per task | about $0.003 at paid prices | $0, runs locally | $0 |

The Gemini column is `gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` as its backup, measured over the public API with `npm run eval -- --url`.

Read these with care:

- The same intents were used to find and fix problems, so 40/40 shows that known cases work. It does not predict the score on new wording.
- The models did not finish every task alone. "Finished by the rule planner" counts the tasks where code took over.
- The Gemini p95 is four replies that waited out a 25 second timeout. The first model now gets 8 seconds before the backup is tried. That change came after this run.
- Before the last round of fixes, the local model passed 37 of 40 intents and 8 of 9 multi-turn chats.

Raw results are in [`evals/results`](evals/results).

**What failed, and what changed**

| Failure with the model | Now in code |
|---|---|
| "I added Idli Sambar", when the server had refused the call | The rule planner finishes the job, or the reply is the server's reason |
| Asked for chicken biryani, got a kathi roll, no explanation | Code searches for the user's own words and says when there is no match |
| Egg fried rice for a user allergic to egg: other rice was offered, with no reason | Code adds "Egg Fried Rice contains egg, so I left it out" |
| "Get me a light jain lunch" found nothing, though a match exists | An empty search by the model is checked again with only the user's limits |

The prompt already covered the last two, and the model still missed them. Checking in code is what fixed them.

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
