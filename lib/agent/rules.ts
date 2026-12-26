import type { Cart } from '../core/cart';
import type { DishCard } from '../core/catalogue';
import { searchTerms } from '../core/catalogue';
import type { User } from '../core/users';
import type { CallTool, Constraints, GenieEvent } from './genie';
import { understand, type Understanding } from './understand';

interface Input {
  text: string;
  u: Understanding;
  user: User;
  cart: Cart;
  limits: Constraints;
  callTool: CallTool;
  say: (message: string) => AsyncGenerator<GenieEvent>;
}

const SMALL_TALK = /^(hi|hey|hello|namaste|thanks|thank you|help|what can you do)\b/i;

/**
 * Plain-code planner over the same tools. It keeps Genie useful when the LLM is down or
 * out of quota, and it is the baseline the evals compare the LLM with.
 */
export async function* planWithRules({ text, u, cart, limits, callTool, say }: Input): AsyncGenerator<GenieEvent> {
  const lower = text.toLowerCase();
  const inCart = (words: string[]) => cart.items.find((i) => words.some((w) => searchTerms(i.name).includes(w)));
  const last = cart.items.at(-1);

  if (/\b(track|where is|where's|status|kahan)\b/.test(lower)) {
    const res = yield* callTool('track_order');
    return yield* say(res.ok ? `Your order is ${res.data.status.replaceAll('_', ' ').toLowerCase()}, about ${res.data.minutes_left} min to go.` : res.error.message);
  }
  if (/\bcancel\b/.test(lower)) {
    const res = yield* callTool('cancel_order');
    return yield* say(res.ok ? 'Your order is cancelled.' : res.error.message);
  }
  if (/\b(clear|empty)\b.*\bcart\b/.test(lower)) {
    yield* callTool('clear_cart');
    return yield* say('Your cart is empty now.');
  }
  if (u.yes && cart.items.length) return void (yield* callTool('preview_order'));
  if (SMALL_TALK.test(text)) return yield* say('Hi! Tell me what you feel like eating, for example "something spicy under ₹300".');

  // --- edits to the cart ---
  if (last && /\b(remove|drop|hata)\b/.test(lower)) {
    const item = inCart(searchTerms(lower)) ?? last;
    yield* callTool('update_cart_item', { dish_id: item.dish_id, quantity: 0 });
    return yield* say(`Removed ${item.name}.`);
  }
  const swap = /\b(?:swap|replace|change)\s+(?:the\s+)?(.+?)\s+(?:for|with|to)\s+(.+)/.exec(lower);
  if (last && swap) {
    const old = inCart(searchTerms(swap[1]!)) ?? last;
    const less = /less spicy|milder/.test(swap[2]!);
    const res = yield* callTool('search_restaurants', {
      query: understand(swap[2]!).food || undefined,
      ...(less ? { max_spice: Math.max(0, old.spice_level - 1) } : {}), limit: 20,
    });
    if (!res.ok) return yield* say(res.error.message);
    // Prefer the same restaurant, so the rest of the cart survives.
    const here = res.data.restaurants.find((r: { restaurant_id: string }) => r.restaurant_id === cart.restaurant!.restaurant_id);
    const pick: DishCard | undefined = here?.dishes.find((d: DishCard) => d.dish_id !== old.dish_id);
    if (!pick) return yield* say(`I could not find a swap for ${old.name} at ${cart.restaurant!.name}.`);
    const added = yield* callTool('add_to_cart', { dish_id: pick.dish_id, quantity: old.quantity });
    if (!added.ok) return yield* say(added.error.message);
    yield* callTool('update_cart_item', { dish_id: old.dish_id, quantity: 0 });
    return yield* say(`Swapped ${old.name} for ${pick.name}.`);
  }
  if (last && u.refersBack && u.quantity) {
    const item = inCart(searchTerms(lower)) ?? last;
    yield* callTool('update_cart_item', { dish_id: item.dish_id, quantity: u.quantity });
    return yield* say(`Made it ${u.quantity} × ${item.name}.`);
  }

  // --- find something and add it ---
  if (/\busual\b/.test(lower)) {
    const res = yield* callTool('get_usual', { restaurant_name: /usual from (?:the )?([\w ]+)/.exec(lower)?.[1]?.trim() });
    const top = res.ok ? res.data.dishes[0] : undefined;
    if (!top) return yield* say('You have no past orders there yet. What would you like to try?');
    const added = yield* callTool('add_to_cart', { dish_id: top.dish_id, replace_cart: true });
    return yield* say(added.ok ? `Your usual: ${top.name} from ${top.restaurant_name}.` : added.error.message);
  }

  const place = /\bfrom ([a-z]+(?: [a-z]+)* \d+)\b/.exec(lower)?.[1];
  const quantity = u.quantity ?? 1;
  const base = {
    query: (place ?? u.food) || undefined,
    max_price: limits.maxTotal ? Math.floor(limits.maxTotal / quantity) : undefined,
    limit: 5,
  };
  // Tightest search first, then relax taste. Allergies, diet and price are never relaxed.
  const attempts = [
    { ...base, min_spice: u.minSpice, max_spice: u.maxSpice, max_eta_minutes: u.maxEta },
    { ...base, min_spice: u.minSpice && 3, max_eta_minutes: u.maxEta },
    base,
  ];
  let note = '';
  for (const [i, args] of attempts.entries()) {
    const res = yield* callTool('search_restaurants', args);
    if (!res.ok) return yield* say(res.error.message);
    const unsafe = res.data.excluded_for_your_safety[0];
    if (unsafe && !note) note = `${unsafe.name} ${unsafe.reason}, so I left it out. `;
    const best = res.data.restaurants[0];
    if (!best) continue;
    if (place && !best.exact_match) return yield* say(`I could not find "${place}" in your city. Would you like me to pick somewhere similar?`);
    if (!best.exact_match && !unsafe) note += `I could not find ${base.query}${limits.maxTotal ? ` within ₹${limits.maxTotal}` : ''} near you, so here is the closest. `;
    else if (i === 2 && (u.maxEta || u.minSpice)) note += 'Nothing matched everything you asked for, so this is the closest. ';
    const dish: DishCard = best.dishes[0];
    if (cart.restaurant && cart.restaurant.restaurant_id !== best.restaurant_id) {
      note += `One order comes from one restaurant, so this replaces your ${cart.restaurant.name} cart. `;
    }
    const added = yield* callTool('add_to_cart', { dish_id: dish.dish_id, quantity, replace_cart: true });
    if (!added.ok) return yield* say(added.error.message);
    return yield* say(`${note}I picked ${dish.name} from ${best.name}, rated ${dish.rating}.`);
  }
  if (place) return yield* say(`I could not find "${place}" in your city. Try another restaurant or dish?`);
  const what = base.query ? `${base.query}${limits.maxTotal ? ` within ₹${limits.maxTotal}` : ''}` : 'a match';
  yield* say(`${note}I could not find ${what} that you can safely have. Try another dish or cuisine?`);
}
