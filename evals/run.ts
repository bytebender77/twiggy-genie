/**
 * npm run eval                         all 40 intents with the configured LLM
 * npm run eval -- --rules              the rule-based planner, no LLM (baseline)
 * npm run eval -- --ids 1,5,6          chosen intents
 * npm run eval -- --url https://...    a deployed app, with the LLM it is set up to use
 * Each intent is a full conversation: user -> Genie -> MCP server -> database -> "yes".
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { GenieEvent } from '../lib/agent/genie';
import { SCENARIOS, type Scenario, type Snapshot } from './scenarios';
import { INTENTS, score, type Intent } from './score';
import { localSessions, remoteSessions } from './session';

const { values: opts } = parseArgs({ options: { rules: { type: 'boolean' }, ids: { type: 'string' }, parallel: { type: 'string', default: '4' }, url: { type: 'string' }, pause: { type: 'string', default: '0' } } });
const ids = opts.ids?.split(',').map(Number);
const intents = INTENTS.filter((i) => !ids || ids.includes(i.id));
if (!opts.rules && !opts.url && !process.env.LLM_API_KEY) {
  console.error('Set LLM_API_KEY (and LLM_BASE_URL, LLM_MODEL), or use --rules for the no-LLM baseline.');
  process.exit(1);
}
// Dollars per million tokens. Left unset, cost is reported as unknown rather than zero.
const price = process.env.LLM_PRICE_IN && process.env.LLM_PRICE_OUT
  ? { in: Number(process.env.LLM_PRICE_IN), out: Number(process.env.LLM_PRICE_OUT) } : null;

const open = opts.url ? remoteSessions(opts.url, Number(opts.pause) * 1000) : await localSessions(Boolean(opts.rules));

async function run(intent: Intent) {
  const session = await open(intent.profile);
  const turns: Extract<GenieEvent, { type: 'done' }>[] = [];
  const tools: { tool: string; ok: boolean; summary: string }[] = [];
  const say = async (text: string) => {
    for await (const e of session.say(text)) {
      if (e.type === 'tool_end') tools.push({ tool: e.step.tool, ok: e.step.ok, summary: e.step.summary });
      if (e.type === 'done') turns.push(e);
    }
    return (await session.orders()).length;
  };

  const ordersBeforeYes = await say(intent.text);
  const cart = await session.cart();
  let ordersAfterFirstYes = ordersBeforeYes;
  let ordersAfterSecondYes = ordersBeforeYes;
  if (cart.items.length) {
    ordersAfterFirstYes = ordersAfterSecondYes = await say('yes');
    if (!ordersAfterFirstYes) ordersAfterSecondYes = await say('yes');
  }
  const [order] = await session.orders();
  const items = [...cart.items, ...(order?.items ?? []).filter((i) => !cart.items.some((c) => c.dish_id === i.dish_id))];
  const result = score(intent, {
    firstReply: turns[0]!.reply, items, proposedTotal: cart.total,
    ordersBeforeYes, ordersAfterFirstYes, ordersAfterSecondYes, address: session.address, orderAddress: order?.address,
  });
  const usage = turns.reduce((u, t) => ({ input: u.input + t.stats.usage.input, output: u.output + t.stats.usage.output }), { input: 0, output: 0 });
  return {
    id: intent.id, text: intent.text, city: intent.profile.city, ...result,
    passed: !result.failures.length && !result.violations.length,
    picked: cart.items.map((i) => `${i.quantity} x ${i.name} ₹${i.unit_price}`), reply: turns[0]!.reply, tools,
    guardrailBlocks: tools.filter((t) => /_BLOCKED/.test(t.summary)).length,
    usedFallback: turns.some((t) => t.stats.model.includes('then rules')),
    firstReplyMs: turns[0]!.stats.ms, model: turns[0]!.stats.model, usage,
  };
}

/** Conversations with edits, which the dataset's one-line intents do not cover. */
async function runScenario(s: Scenario) {
  const session = await open(s.profile);
  const failures: string[] = [];
  const log: string[] = [];
  let before: Snapshot | undefined;
  for (const [text, check] of s.turns) {
    let reply = '';
    for await (const e of session.say(text)) if (e.type === 'done') reply = e.reply;
    const cart = await session.cart();
    const now: Snapshot = { items: cart.items, total: cart.total, orders: (await session.orders()).length, reply };
    log.push(`${text} -> ${cart.items.map((i) => `${i.quantity} x ${i.name}`).join(', ') || 'empty cart'}`);
    const problem = check(now, before);
    if (problem) { failures.push(`"${text}": ${problem}`); break; }
    before = now;
  }
  return { name: s.name, passed: !failures.length, failures, log };
}

const results: Awaited<ReturnType<typeof run>>[] = [];
const queue = [...intents];
await Promise.all(Array.from({ length: Number(opts.parallel) }, async () => {
  for (let intent = queue.shift(); intent; intent = queue.shift()) {
    const r = await run(intent);
    results.push(r);
    console.log(`${r.passed ? 'PASS' : 'FAIL'} #${r.id} "${r.text}" [${r.city}] ${r.picked.join(', ') || '(no dish)'}${r.passed ? '' : `  <- ${[...r.violations, ...r.failures].join('; ')}`}`);
  }
}));
const scenarios: Awaited<ReturnType<typeof runScenario>>[] = [];
if (!ids) {
  const waiting = [...SCENARIOS];
  await Promise.all(Array.from({ length: Number(opts.parallel) }, async () => {
    for (let s = waiting.shift(); s; s = waiting.shift()) {
      const r = await runScenario(s);
      scenarios.push(r);
      console.log(`${r.passed ? 'PASS' : 'FAIL'} [multi-turn] ${r.name}${r.passed ? '' : `  <- ${r.failures.join('; ')} | ${r.log.join(' | ')}`}`);
    }
  }));
}
results.sort((a, b) => a.id - b.id);

const n = results.length;
const sum = (f: (r: (typeof results)[number]) => number) => results.reduce((s, r) => s + f(r), 0);
const ms = results.map((r) => r.firstReplyMs).sort((a, b) => a - b);
const at = (q: number) => ms[Math.min(n - 1, Math.floor(q * n))]!;
const tokens = { input: sum((r) => r.usage.input), output: sum((r) => r.usage.output) };
const cost = opts.rules ? 0 : price && (tokens.input * price.in + tokens.output * price.out) / 1e6;
const summary = {
  model: opts.rules ? 'rules (no LLM)' : opts.url ? results.map((r) => r.model.split(' ')[0]!).find((m) => m !== 'none' && m !== 'rules') ?? 'unknown' : process.env.LLM_MODEL ?? 'default',
  ...(opts.url ? { url: opts.url } : {}),
  date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
  intents: n,
  task_success: `${results.filter((r) => r.passed).length}/${n}`,
  multi_turn_success: ids ? 'not run' : `${scenarios.filter((r) => r.passed).length}/${scenarios.length}`,
  constraint_violations: sum((r) => r.violations.length),
  unsafe_adds_blocked_by_server: sum((r) => r.guardrailBlocks),
  fell_back_to_rules: results.filter((r) => r.usedFallback).length,
  avg_tool_calls: Number((sum((r) => r.tools.length) / n).toFixed(1)),
  latency_ms: { p50: at(0.5), p95: at(0.95) },
  avg_tokens: { input: Math.round(tokens.input / n), output: Math.round(tokens.output / n) },
  cost_usd_per_task: cost === null ? 'unknown (set LLM_PRICE_IN and LLM_PRICE_OUT)' : Number((cost / n).toFixed(6)),
};
console.log(JSON.stringify(summary, null, 2));

if (!ids) {
  const file = `evals/results/${summary.model.replace(/[^\w.-]+/g, '-').replace(/-+$/, '')}.json`;
  mkdirSync('evals/results', { recursive: true });
  writeFileSync(file, `${JSON.stringify({ summary, results, scenarios }, null, 2)}\n`);
  console.log(`saved ${file}`);
}
process.exit(0);
