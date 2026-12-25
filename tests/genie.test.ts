import { beforeAll, describe, expect, it } from 'vitest';
import { runTurn, withoutFalseClaim, type GenieEvent } from '../lib/agent/genie';
import type { Llm } from '../lib/agent/llm';
import type { User } from '../lib/core/users';
import type { Db } from '../lib/db';
import { DISHES, findDish, makeUser, testDb } from './helpers';

let db: Db;
beforeAll(async () => { db = await testDb(); });

type Script = (string | { name: string; args?: object })[];

/** A model that follows a script: each entry is one reply, either text or a tool call. */
const scripted = (script: Script): Llm => async function* () {
  const step = script.shift() ?? 'ok';
  const base = { usage: { input: 1, output: 1 }, model: 'scripted' };
  if (typeof step === 'string') { yield step; return { ...base, text: step, toolCalls: [] }; }
  return { ...base, text: '', toolCalls: [{ id: 'c1', name: step.name, args: JSON.stringify(step.args ?? {}) }] };
};

async function say(user: User, text: string, script: Script | null = []) {
  const events: GenieEvent[] = [];
  for await (const e of runTurn(db, user, text, script && scripted(script))) events.push(e);
  const done = events.at(-1) as Extract<GenieEvent, { type: 'done' }>;
  return { ...done, tools: events.filter((e) => e.type === 'tool_end').map((e) => e.step.tool), steps: events.filter((e) => e.type === 'tool_end').map((e) => e.step) };
}
const orders = async (u: User) => (await db.query<{ n: number }>('select count(*)::int as n from orders where user_id = $1', [u.id]))[0]!.n;
const dish = (max = 400) => findDish('Bengaluru', (d, r) => r.is_open && !d.allergens.length && d.veg_type === 'veg' && d.price <= max);

describe('confirmation', () => {
  it('previews in code after a cart change and orders only on the user\'s yes', async () => {
    const user = await makeUser(db);
    const first = await say(user, 'get me a dosa', [{ name: 'add_to_cart', args: { dish_id: dish().id } }, 'Picked a dosa.']);
    expect(first.tools).toEqual(['add_to_cart', 'preview_order']);
    expect(first.reply).toContain('Reply **yes** to confirm');
    expect(await orders(user)).toBe(0);
    const second = await say(user, 'yes');
    expect(second.tools).toEqual(['place_order']);
    expect(second.stats.model).toBe('none');
    expect(await orders(user)).toBe(1);
  });

  it('refuses when the model tries to place the order itself', async () => {
    const user = await makeUser(db);
    const res = await say(user, 'get me a dosa now', [
      { name: 'add_to_cart', args: { dish_id: dish().id } }, { name: 'preview_order' },
      { name: 'place_order', args: { confirmation_id: 'cnf_x' } }, 'Your order has been placed! Enjoy.',
    ]);
    expect(res.tools).not.toContain('place_order');
    expect(res.reply).not.toMatch(/has been placed/);
    expect(res.reply).toContain('Reply **yes** to confirm');
    expect(await orders(user)).toBe(0);
  });

  it('a yes counts only for the preview in the previous message', async () => {
    const user = await makeUser(db);
    await say(user, 'get me a dosa', [{ name: 'add_to_cart', args: { dish_id: dish().id } }, 'Picked.']);
    await say(user, 'do you have dessert?', ['Yes, gulab jamun. Shall I add it?']);
    const res = await say(user, 'yes', [{ name: 'preview_order' }, 'Here you go.']);
    expect(await orders(user)).toBe(0);
    expect(res.reply).toContain('Reply **yes** to confirm');
    await say(user, 'yes');
    expect(await orders(user)).toBe(1);
  });

  it('needs two separate yeses above 2,000, and a change in between resets it', async () => {
    const user = await makeUser(db);
    const d = dish();
    await say(user, 'dosas for the office', [{ name: 'add_to_cart', args: { dish_id: d.id, quantity: Math.ceil(2001 / d.price) } }, 'Added.']);
    expect((await say(user, 'yes')).reply).toContain('once more');
    expect(await orders(user)).toBe(0);
    await say(user, 'make it 20', [{ name: 'update_cart_item', args: { dish_id: d.id, quantity: 20 } }, 'Done.']);
    await say(user, 'yes');
    expect(await orders(user)).toBe(0);
    await say(user, 'yes');
    expect(await orders(user)).toBe(1);
  });

  it('a no keeps the cart and orders nothing', async () => {
    const user = await makeUser(db);
    await say(user, 'get me a dosa', [{ name: 'add_to_cart', args: { dish_id: dish().id } }, 'Picked.']);
    expect((await say(user, 'no')).reply).toContain('nothing was ordered');
    await say(user, 'yes', ['Sure.']);
    expect(await orders(user)).toBe(0);
  });
});

describe('guardrails around the model', () => {
  it('enforces an allergy said in chat even if the model forgets it', async () => {
    const user = await makeUser(db);
    const peanut = findDish('Bengaluru', (d, r) => r.is_open && d.allergens.includes('peanut'));
    const res = await say(user, 'chaat please, no peanuts', [{ name: 'add_to_cart', args: { dish_id: peanut.id } }, 'Sorry, that has peanuts.']);
    expect(res.steps[0]).toMatchObject({ ok: false, args: { avoid_allergens: ['peanut'] } });
    const later = await say(user, 'add bhel puri', [{ name: 'add_to_cart', args: { dish_id: peanut.id } }, 'Still no.']);
    expect(later.steps[0]!.summary).toContain('ALLERGEN_BLOCKED');
  });

  it('carries a stated limit into the cart, so going over asks twice', async () => {
    const user = await makeUser(db);
    const d = dish();
    const res = await say(user, `a dosa under ${d.price - 1}`, [{ name: 'add_to_cart', args: { dish_id: d.id } }, 'Added.']);
    expect(res.preview?.second_confirmation_reasons).toEqual(['OVER_BUDGET']);
  });

  it('survives bad tool names, bad JSON and an LLM outage', async () => {
    const user = await makeUser(db);
    const res = await say(user, 'get me a dosa', [{ name: 'buy_everything' }, 'Hmm, let me know.']);
    expect(res.steps[0]!.ok).toBe(false);
    const events: GenieEvent[] = [];
    const broken: Llm = async function* () { throw new Error('429'); };
    for await (const e of runTurn(db, user, 'get me a masala dosa', broken)) events.push(e);
    const done = events.at(-1) as Extract<GenieEvent, { type: 'done' }>;
    expect(done.preview?.items[0]?.name).toMatch(/Dosa/);
    expect(done.stats.model).toContain('rules');
  });

  it('removes a false claim but keeps the rest', () => {
    expect(withoutFalseClaim('Great pick! Your order has been placed. Anything else?')).toBe('Great pick! Anything else?');
    expect(withoutFalseClaim('Shall I place this order?')).toBe('Shall I place this order?');
  });
});

describe('a model that talks instead of acting', () => {
  it('is reminded once and its filler text is dropped', async () => {
    const res = await say(await makeUser(db), 'masala dosa please', ['Great choice! Searching...', { name: 'add_to_cart', args: { dish_id: dish().id } }, 'Picked a dosa.']);
    expect(res.reply).not.toContain('Searching');
    expect(res.tools).toEqual(['add_to_cart', 'preview_order']);
  });
  it('hands over when it finds an exact match but keeps asking which one', async () => {
    const res = await say(await makeUser(db), 'masala dosa please', [{ name: 'search_restaurants', args: { query: 'masala dosa' } }, 'Which one?', 'Which one would you like?']);
    expect(res.preview?.items[0]?.name).toMatch(/Masala Dosa/);
    expect(res.reply).not.toContain('Which one');
  });
  it('checks in code before accepting that nothing was found', async () => {
    const tooNarrow = { name: 'search_restaurants', args: { query: 'masala dosa', max_price: 1 } };
    const res = await say(await makeUser(db), 'masala dosa please', [tooNarrow, 'Sorry, there is no masala dosa.', 'Sorry, there is no masala dosa.']);
    expect(res.preview?.items[0]?.name).toMatch(/Masala Dosa/);
    expect(res.reply).not.toContain('Sorry');
  });
  it('says why the dish the user named was left out, even if the model does not', async () => {
    const user = await makeUser(db, { allergens: ['egg'] });
    const search = { name: 'search_restaurants', args: { query: 'fried rice' } };
    const res = await say(user, 'egg fried rice please', [search, 'How about Jeera Rice?', 'How about Jeera Rice?']);
    expect(res.reply).toMatch(/Egg Fried Rice contains egg, so I left it out/);
    const fine = await say(await makeUser(db), 'masala dosa please', [{ name: 'add_to_cart', args: { dish_id: dish().id } }, 'Picked it.']);
    expect(fine.reply).not.toContain('left it out');
  });
  it('never says it added a dish when the server refused', async () => {
    const claim = 'I added it to your cart!';
    const bad = { name: 'add_to_cart', args: { dish_id: 'D999999' } };
    const res = await say(await makeUser(db), 'masala dosa please', [bad, claim]);
    expect(res.preview?.items[0]?.name).toMatch(/Masala Dosa/); // the rule planner finished the job
    expect(res.reply).not.toContain(claim);
    const peanut = findDish('Bengaluru', (d, r) => r.is_open && d.allergens.includes('peanut'));
    const unsafe = await say(await makeUser(db, { allergens: ['peanut'] }), 'masala dosa please', [{ name: 'add_to_cart', args: { dish_id: peanut.id } }, claim]);
    expect(unsafe.reply).toMatch(/peanut/);
    expect(unsafe.reply).not.toContain(claim);
  });
  it('says so when the dish is a substitute', async () => {
    const user = await makeUser(db, { city: 'Delhi' });
    const roll = findDish('Delhi', (d, r) => r.is_open && /Chicken Kathi Roll/.test(d.name));
    const res = await say(user, 'chicken biryani for two', [{ name: 'add_to_cart', args: { dish_id: roll.id, quantity: 2 } }, 'Picked a chicken roll.']);
    expect(res.reply).toMatch(/could not find chicken biryani/i);
  });
  it('finishes an edit the model only talked about', async () => {
    const user = await makeUser(db, { diet: 'veg' });
    const first = (await say(user, 'kadai paneer', null)).preview!.items[0]!;
    const res = await say(user, 'swap the paneer for something less spicy', [{ name: 'view_cart' }, 'Here is a milder option.', 'Here is a milder option.']);
    expect(res.preview!.items[0]!.spice_level).toBeLessThan(first.spice_level);
  });
  it('lets a plain question stay a question', async () => {
    const res = await say(await makeUser(db), 'do you have masala dosa?', [{ name: 'search_restaurants', args: { query: 'masala dosa' } }, 'Yes, at three places.']);
    expect(res.preview).toBeUndefined();
  });
  it('hands over to the rule planner if it still will not act', async () => {
    const res = await say(await makeUser(db), 'masala dosa please', ['Searching...', 'Still searching...']);
    expect(res.stats.model).toBe('scripted then rules');
    expect(res.preview?.items[0]?.name).toMatch(/Dosa/);
    expect(res.reply).not.toContain('earching');
  });
});

describe('asking', () => {
  it('asks once without calling the model, then acts', async () => {
    const user = await makeUser(db);
    for (const text of ['something nice', 'make it two']) {
      const res = await say(await makeUser(db), text, [{ name: 'add_to_cart', args: { dish_id: dish().id } }]);
      expect(res.reply).toMatch(/\?/);
      expect(res.tools).toEqual([]);
    }
    await say(user, 'something nice');
    const res = await say(user, 'anything is fine', [{ name: 'add_to_cart', args: { dish_id: dish().id } }, 'Here.']);
    expect(res.tools).toContain('preview_order');
  });
  it('does not ask what to eat when the user wants to track an order', async () => {
    expect((await say(await makeUser(db), 'track my order', null)).tools).toEqual(['track_order']);
  });
});

describe('rule-based planner (no LLM)', () => {
  it('handles a multi-turn order with edits', async () => {
    const user = await makeUser(db, { diet: 'veg' });
    const first = await say(user, 'kadai paneer', null);
    const paneer = first.preview!.items[0]!;
    expect(paneer.name).toMatch(/Paneer/);
    expect((await say(user, 'make it two', null)).preview!.items[0]!.quantity).toBe(2);
    const swapped = (await say(user, 'swap the paneer for something less spicy', null)).preview!;
    expect(swapped.items).toHaveLength(1);
    expect(swapped.items[0]!.quantity).toBe(2);
    expect(swapped.items[0]!.spice_level).toBeLessThan(paneer.spice_level);
    expect(DISHES.find((d) => d.id === swapped.items[0]!.dish_id).veg_type).toBe('veg');
  });
});
