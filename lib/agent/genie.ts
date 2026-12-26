import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Cart } from '../core/cart';
import { tighten, type Allergen, type Diet } from '../core/guardrails';
import type { Order, Preview } from '../core/orders';
import type { User } from '../core/users';
import type { Db } from '../db';
import { handleMcp } from '../mcp/handler';
import type { Llm, Message, Tool, Usage } from './llm';
import { systemPrompt } from './prompt';
import { planWithRules } from './rules';
import { understand, type Understanding } from './understand';

export interface Constraints { avoid: Allergen[]; diet?: Diet; maxTotal?: number }

interface State {
  limits: Constraints;
  /**
   * What a yes would confirm. Set only by a preview or a "needs second confirmation" reply,
   * and only good for the very next message: a later yes may be answering something else.
   */
  pending?: { confirmationId: string; shownInTurn: number };
  turnCount?: number;
  /** Genie asked a question last turn, so this turn it must act. */
  asked?: boolean;
}

export interface TraceStep { tool: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number }
export interface Turn { user: string; reply: string; trace: TraceStep[]; steps: Message[]; preview?: Preview; order?: Order }

export type GenieEvent =
  | { type: 'text'; delta: string }
  | { type: 'text_reset'; reply: string } // drop interim text such as "let me look..."
  | { type: 'tool_start'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_end'; step: TraceStep }
  | { type: 'cart'; cart: Cart }
  | { type: 'done'; reply: string; preview?: Preview; order?: Order; stats: Stats };

export interface Stats { toolCalls: number; usage: Usage; model: string; ms: number }

type ToolResult = { ok: true; data: any } | { ok: false; error: { code: string; message: string } };
export type CallTool = (name: string, args?: Record<string, unknown>) => AsyncGenerator<GenieEvent, ToolResult>;

const MAX_STEPS = 8;
/** The model never sees place_order. Only code calls it, and only after the user's yes. */
const HIDDEN_FROM_MODEL = new Set(['place_order']);
const CART_TOOLS = new Set(['add_to_cart', 'update_cart_item', 'clear_cart']);

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

export async function loadConversation(db: Db, user: User): Promise<{ turns: Turn[]; state: State }> {
  const [row] = await db.query<{ turns: Turn[]; state: State }>('select turns, state from conversations where user_id = $1', [user.id]);
  return { turns: row?.turns ?? [], state: { ...row?.state, limits: { avoid: [], ...row?.state?.limits } } };
}

const save = (db: Db, user: User, turns: Turn[], state: State) =>
  db.query(
    `insert into conversations (user_id, turns, state) values ($1, $2, $3)
     on conflict (user_id) do update set turns = excluded.turns, state = excluded.state, updated_at = now()`,
    [user.id, JSON.stringify(turns.slice(-30)), JSON.stringify(state)],
  );

/** Allergies pile up for the whole chat. Diet and spending limits follow the latest message. */
function updateLimits(limits: Constraints, u: Understanding): Constraints {
  return {
    avoid: [...new Set([...limits.avoid, ...u.avoid])],
    diet: u.diet ?? (u.wantsMeatOrEgg ? undefined : limits.diet), // the profile diet still applies
    maxTotal: u.maxTotal ?? limits.maxTotal,
  };
}

/** Old turns keep only their words; the last two keep tool results, so "the second one" resolves. */
function history(turns: Turn[]): Message[] {
  return turns.slice(-10).flatMap((t, i, all): Message[] => [
    { role: 'user', content: t.user },
    ...(i >= all.length - 2 ? t.steps : []),
    { role: 'assistant', content: t.reply },
  ]);
}

function previewText(p: Preview): string {
  const lines = p.items.map((i) => `• ${i.quantity} × ${i.name}: ${rupees(i.line_total)}`);
  const warnings = [
    p.second_confirmation_reasons.includes('ABOVE_2000') && 'This is above ₹2,000, so I will ask you twice.',
    p.second_confirmation_reasons.includes('OVER_BUDGET') && `This is over your ${rupees(p.budget!)} budget.`,
  ].filter(Boolean);
  return [
    `**${p.restaurant!.name}**`, ...lines,
    `Total **${rupees(p.total)}**, about ${p.eta_minutes} min to ${p.address}`,
    ...warnings,
    'Shall I place this order? Reply **yes** to confirm.',
  ].join('\n');
}

const summarise = (name: string, r: ToolResult): string => {
  if (!r.ok) return `${r.error.code}: ${r.error.message}`;
  const d = r.data;
  switch (name) {
    case 'search_restaurants': return d.restaurants.length ? `${d.total_restaurants} restaurants, top: ${d.restaurants[0].name}` : 'no matches';
    case 'get_menu': return `${d.name}: ${d.dishes.filter((x: { allowed: boolean }) => x.allowed).length} of ${d.dishes.length} dishes are safe for you`;
    case 'get_usual': return `${d.dishes.length} past favourites`;
    case 'preview_order': return `total ${rupees(d.total)}, ${d.eta_minutes} min`;
    case 'place_order': return d.status === 'PLACED' ? 'placed' : 'needs a second yes';
    case 'track_order': case 'cancel_order': return d.status.replaceAll('_', ' ').toLowerCase();
    default: return `${d.items.length} in cart, ${rupees(d.total)}`;
  }
};

/**
 * One chat turn. Decides in this order, all in code before any model runs:
 *   1. a yes to the preview Genie just showed -> place_order
 *   2. a no to it      -> drop the preview
 *   3. nothing to go on -> ask one question
 *   4. anything else    -> let the model act with tools
 * After 4, if the cart changed, code runs preview_order itself.
 */
export async function* runTurn(db: Db, user: User, text: string, llm: Llm | null): AsyncGenerator<GenieEvent> {
  const startedAt = Date.now();
  const { turns, state } = await loadConversation(db, user);
  const u = understand(text);
  state.limits = updateLimits(state.limits, u);
  const turnNumber = (state.turnCount = (state.turnCount ?? 0) + 1);
  if (state.pending?.shownInTurn !== turnNumber - 1) state.pending = undefined;

  // Genie is an ordinary MCP client of the same /mcp handler outside assistants use.
  const mcp = new Client({ name: 'genie', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL('http://twiggy.internal/mcp'), {
    fetch: (url, init) => handleMcp(db, user, new Request(url, init)),
  }));

  const turn: Turn = { user: text, reply: '', trace: [], steps: [] };
  const stats: Stats = { toolCalls: 0, usage: { input: 0, output: 0 }, model: 'none', ms: 0 };
  let cartTouched = false;
  let foundExactMatch = false;
  let foundAnything = false;
  let addRefused: { code: string; message: string } | undefined; // the last add_to_cart, if it failed

  const callTool: CallTool = async function* (name, rawArgs = {}) {
    const args = withLimits(name, rawArgs, user, state.limits, u);
    yield { type: 'tool_start', tool: name, args };
    const t0 = Date.now();
    let result: ToolResult;
    try {
      const res = await mcp.callTool({ name, arguments: args });
      const first = res.content[0];
      const raw = first?.type === 'text' ? first.text : '';
      result = res.isError ? { ok: false, error: parseError(raw) } : { ok: true, data: res.structuredContent };
    } catch (err) { // for example a tool name the model made up
      result = { ok: false, error: { code: 'BAD_CALL', message: err instanceof Error ? err.message : 'Tool call failed' } };
    }
    stats.toolCalls++;
    const step = { tool: name, args, ok: result.ok, summary: summarise(name, result), ms: Date.now() - t0 };
    turn.trace.push(step);
    yield { type: 'tool_end', step };
    if (name === 'add_to_cart') addRefused = result.ok ? undefined : result.error;
    if (result.ok && CART_TOOLS.has(name)) {
      cartTouched = true;
      state.pending = undefined; // the old preview no longer describes the cart
      yield { type: 'cart', cart: result.data };
    }
    if (result.ok && name === 'preview_order') {
      cartTouched = false;
      turn.preview = result.data;
      state.pending = { confirmationId: result.data.confirmation_id, shownInTurn: turnNumber };
    }
    if (result.ok && name === 'search_restaurants') {
      foundExactMatch ||= Boolean(result.data.restaurants[0]?.exact_match);
      foundAnything ||= result.data.restaurants.length > 0 || result.data.excluded_for_your_safety.length > 0;
    }
    if (result.ok && (name === 'track_order' || name === 'cancel_order')) turn.order = result.data;
    return result;
  };

  const say = async function* (message: string): AsyncGenerator<GenieEvent> {
    const delta = turn.reply ? `\n\n${message}` : message;
    turn.reply += delta;
    yield { type: 'text', delta };
  };

  try {
    let cart = (yield* quietly(mcp, 'view_cart')) as Cart;
    // Ask or act: once the message names something to work with, talking alone is not an answer.
    const mustAct = !u.isQuestion && (u.hasTarget || u.aboutOrder || (u.refersBack && cart.items.length > 0));

    if (u.yes && state.pending) {
      yield* confirm(state.pending.confirmationId);
    } else if (u.no && state.pending) {
      state.pending = undefined;
      yield* say('No problem, nothing was ordered. Your cart is still here. What should I change?');
    } else if (shouldAsk(u, cart, turns, state)) {
      state.asked = true;
      yield* say(question(u, user));
      return;
    } else {
      yield* act(cart);
      if (cartTouched) yield* preview();
      else if (turn.preview) yield* say(previewText(turn.preview)); // the model previewed it itself
    }
    state.asked = !turn.preview && turn.reply.trimEnd().endsWith('?'); // the model may have asked too

    async function* confirm(confirmationId: string): AsyncGenerator<GenieEvent> {
      state.pending = undefined;
      const res = yield* callTool('place_order', { confirmation_id: confirmationId });
      if (!res.ok) {
        yield* say(`I could not place it: ${res.error.message}`);
        if (['CART_CHANGED', 'CONFIRMATION_EXPIRED', 'INVALID_CONFIRMATION'].includes(res.error.code)) yield* preview();
      } else if (res.data.status === 'NEEDS_SECOND_CONFIRMATION') {
        state.pending = { confirmationId: res.data.confirmation_id, shownInTurn: turnNumber };
        const above = res.data.reasons.includes('ABOVE_2000');
        const total = rupees(cart.total);
        yield* say(`Just checking, because ${total} is ${above ? 'above ₹2,000' : `over your ${rupees(cart.budget!)} budget`}: nothing is ordered yet. Reply **yes** once more to place it, or tell me what to change.`);
      } else {
        turn.order = res.data.order as Order;
        state.limits = { avoid: state.limits.avoid };
        yield* say(`Done! Your order from ${turn.order.restaurant.name} is placed: ${rupees(turn.order.total)}, arriving in about ${turn.order.eta_minutes} min. I will post updates here. You can cancel until they start cooking.`);
        cart = (yield* quietly(mcp, 'view_cart')) as Cart;
        yield { type: 'cart', cart };
      }
    }

    async function* preview(): AsyncGenerator<GenieEvent> {
      const res = yield* callTool('preview_order');
      if (res.ok) yield* say(previewText(res.data));
      else if (res.error.code !== 'CART_EMPTY') yield* say(res.error.message);
    }

    async function* act(current: Cart): AsyncGenerator<GenieEvent> {
      if (u.unknownAllergies.length) {
        yield* say(`Please note: our menus do not list ${u.unknownAllergies.join(', ')} as an allergen, so I cannot check dishes for it.`);
      }
      const rules = () => planWithRules({ text, u, user, cart: current, limits: state.limits, callTool, say });
      if (!llm) {
        stats.model = 'rules';
        return yield* rules();
      }
      try {
        yield* act_with_model(llm, current);
      } catch (err) {
        console.error('LLM failed, using the rule-based planner', err instanceof Error ? err.message : err);
        stats.model = `${stats.model} then rules`;
        // If the model already changed the cart, repeating the request would double it.
        if (!cartTouched) yield* rules();
        return;
      }
      if (!mustAct || u.aboutOrder && turn.trace.length) return;
      // A clear order must end in a preview, or in a "not available" that code has checked. Hand over if
      // the model never acted, changed nothing although a match or an item to edit exists, or searched
      // with so many filters that nothing came back.
      const used = (tool: string) => turn.trace.some((s) => s.tool === tool);
      const badCall = addRefused && ['INVALID_ARGUMENTS', 'BAD_CALL', 'DISH_NOT_FOUND'].includes(addRefused.code);
      const unfinished = !cartTouched && !turn.preview && (!addRefused || badCall);
      const searchedInVain = used('search_restaurants') && !used('get_menu') && !foundAnything;
      if (!turn.trace.length || (unfinished && (foundExactMatch || searchedInVain || badCall || u.refersBack))) {
        stats.model = `${stats.model} then rules`;
        yield* resetTo('');
        yield* rules();
      } else if (addRefused && !cartTouched) {
        yield* resetTo(addRefused.message); // never "I added it" when the server said no
      } else {
        const note = yield* whyNotWhatTheyAsked();
        if (note) yield* resetTo(`${note} ${turn.reply}`);
      }
    }

    /**
     * Models offer something else and forget to say why. Code searches for the user's own words, and
     * if there is no safe match, the reply must say so.
     */
    async function* whyNotWhatTheyAsked(): AsyncGenerator<GenieEvent, string> {
      if (!u.food || u.refersBack || u.food.includes('usual')) return '';
      const args = withLimits('search_restaurants', { query: u.food, limit: 1 }, user, state.limits, u);
      const found = (yield* quietly(mcp, 'search_restaurants', args)) as { restaurants: { exact_match: boolean }[]; excluded_for_your_safety: { name: string; reason: string }[] };
      if (found.restaurants[0]?.exact_match) return '';
      const reply = turn.reply.toLowerCase();
      const unsafe = found.excluded_for_your_safety[0];
      if (unsafe) return reply.includes(unsafe.reason.toLowerCase()) ? '' : `${unsafe.name} ${unsafe.reason}, so I left it out.`;
      return /could ?n.t|could not|can.?t find|not find|not available|unavailable|do(es)?n.t have/.test(reply) ? '' : `I could not find ${u.food}${state.limits.maxTotal ? ` within ${rupees(state.limits.maxTotal)}` : ''} near you, so this is the closest.`;
    }

    async function* resetTo(reply: string): AsyncGenerator<GenieEvent> {
      turn.reply = reply;
      yield { type: 'text_reset', reply };
    }

    async function* act_with_model(model: Llm, current: Cart): AsyncGenerator<GenieEvent> {
      const { tools } = await mcp.listTools();
      const offered: Tool[] = tools
        .filter((t) => !HIDDEN_FROM_MODEL.has(t.name))
        .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
      const hint = u.yes ? 'The user agreed to your last message. If you offered to do something, do it now. If not, call preview_order.'
        : state.asked ? 'You already asked a question. Do not ask another: pick something sensible and act.'
        : undefined;
      const messages: Message[] = [
        { role: 'system', content: systemPrompt(user, current, state.limits, hint) },
        ...history(turns),
        { role: 'user', content: text },
      ];

      let reminded = false;
      for (let i = 0; i < MAX_STEPS; i++) {
        const before = turn.reply;
        const stream = model(messages, offered, mustAct && !turn.trace.length);
        const prefix = turn.reply && !turn.reply.endsWith('\n') ? '\n\n' : '';
        let chunk = await stream.next();
        let first = true;
        while (!chunk.done) {
          const delta = first ? prefix + chunk.value : chunk.value;
          first = false;
          turn.reply += delta;
          yield { type: 'text', delta };
          chunk = await stream.next();
        }
        const out = chunk.value;
        stats.model = out.model;
        stats.usage.input += out.usage.input;
        stats.usage.output += out.usage.output;
        if (!out.toolCalls.length) {
          // Smaller models announce a search without running it, or list options for a clear order.
          const reminder = !mustAct || u.aboutOrder || reminded ? undefined
            : !turn.trace.length ? '(You have not done anything yet. Call a tool now.)'
            : foundExactMatch && !cartTouched && !turn.preview ? '(Do not make me choose. If a result fits what I asked for, call add_to_cart for the best one now. If none fits, tell me.)'
            : undefined;
          if (!reminder) return;
          reminded = true;
          messages.push({ role: 'assistant', content: out.text }, { role: 'user', content: reminder });
          yield* resetTo(before);
          continue;
        }
        if (out.text) yield* resetTo(before);

        push({
          role: 'assistant', content: out.text || null,
          tool_calls: out.toolCalls.map((c) => ({
            id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' }, ...(c.extra ? { extra_content: c.extra } : {}),
          })),
        });
        for (const call of out.toolCalls) {
          const args = parseArgs(call.args);
          const result: ToolResult =
            HIDDEN_FROM_MODEL.has(call.name) ? { ok: false, error: { code: 'NOT_ALLOWED', message: 'Only the user can confirm an order.' } }
            : args ? yield* callTool(call.name, args)
            : { ok: false, error: { code: 'BAD_JSON', message: 'Arguments were not valid JSON' } };
          push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result.ok ? result.data : { error: result.error }) });
        }
      }

      function push(message: Message) {
        messages.push(message);
        turn.steps.push(message);
      }
    }
  } finally {
    await mcp.close();
    if (!turn.order) turn.reply = withoutFalseClaim(turn.reply);
    if (!turn.reply) turn.reply = 'Sorry, I did not get that. Could you say it another way?';
    stats.ms = Date.now() - startedAt;
    await save(db, user, [...turns, turn], state);
    yield { type: 'done', reply: turn.reply, preview: turn.preview, order: turn.order, stats };
  }
}

/** Reads a tool without showing it in the trace. */
async function* quietly(mcp: Client, name: string, args: Record<string, unknown> = {}): AsyncGenerator<GenieEvent, unknown> {
  return (await mcp.callTool({ name, arguments: args })).structuredContent;
}

/** Puts the user's stated limits on every search and add, whatever the model passed. */
function withLimits(name: string, args: Record<string, unknown>, user: User, limits: Constraints, u: Understanding): Record<string, unknown> {
  if (!['search_restaurants', 'get_menu', 'add_to_cart'].includes(name)) return args;
  const said = Array.isArray(args.avoid_allergens) ? (args.avoid_allergens as Allergen[]) : [];
  const rules = tighten({ diet: user.diet, allergens: limits.avoid }, { diet: limits.diet, allergens: said });
  const out: Record<string, unknown> = { ...args, diet: rules.diet, avoid_allergens: rules.allergens };
  if (name === 'add_to_cart' && limits.maxTotal) out.max_total = limits.maxTotal;
  if (name === 'search_restaurants') {
    if (limits.maxTotal) out.max_price = Math.min(Number(args.max_price ?? Infinity), limits.maxTotal);
    if (u.maxEta && args.max_eta_minutes === undefined) out.max_eta_minutes = u.maxEta;
    if (u.food && !args.query) out.query = u.food; // models sometimes search "Biryani" when asked for chicken biryani
  }
  return out;
}

/** Ask only when there is nothing to search for. Never twice in a row. */
function shouldAsk(u: Understanding, cart: Cart, turns: Turn[], state: State): boolean {
  if (state.asked || u.hasTarget || u.aboutOrder || cart.items.length) return false;
  const nothingToReferTo = !turns.some((t) => t.trace.some((s) => s.tool === 'search_restaurants' || s.tool === 'get_menu'));
  return (u.refersBack && nothingToReferTo) || (u.wantsFood && !u.refersBack);
}

function question(u: Understanding, user: User): string {
  if (u.refersBack) return 'Happy to, but your cart is empty right now. Which dish would you like, and how many?';
  const hour = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hourCycle: 'h23' }));
  const ideas = hour < 11 ? 'idli, dosa or something light' : hour < 16 ? 'a thali, biryani or something light' : hour < 19 ? 'chaat, a roll or something sweet' : 'a curry, biryani or something light';
  return `What are you in the mood for: ${ideas}?${user.budget ? ` I will keep it within ₹${user.budget}.` : ''}`;
}

/** Last line of defence for wording: the model must not claim an order that does not exist. */
export const withoutFalseClaim = (reply: string): string =>
  reply.replace(/[^.!?\n]*\border (?:has been |is |was )?(?:now |successfully )?(?:placed|confirmed)\b[^.!?\n]*[.!?]?/gi, '').trim();

function parseArgs(raw: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(raw || '{}');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    // Small models send null, "" or a limit of 0 for "not set".
    return Object.fromEntries(Object.entries(value).filter(([k, v]) => v !== null && v !== '' && !(v === 0 && k.startsWith('max_') && k !== 'max_spice')));
  } catch {
    return undefined;
  }
}

function parseError(raw: string): { code: string; message: string } {
  try {
    return JSON.parse(raw).error;
  } catch {
    return { code: 'INVALID_ARGUMENTS', message: raw.slice(0, 300) };
  }
}
