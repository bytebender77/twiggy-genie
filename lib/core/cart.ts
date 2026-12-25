import { createHash } from 'node:crypto';
import type { Db } from '../db';
import { DISH_COLUMNS, findRestaurant, type Dish, type Restaurant } from './catalogue';
import { AppError } from './errors';
import { MAX_DELIVERY_KM, distanceKm, etaMinutes } from './geo';
import { blocksFor, secondConfirmReasons, tighten, type Allergen, type Diet, type FoodRules } from './guardrails';
import type { User } from './users';

export const MAX_QUANTITY = 50;

/** What the user said for this order, on top of their profile. */
export interface OrderConstraints {
  avoid_allergens?: Allergen[];
  diet?: Diet;
  max_total?: number;
}

interface CartRow { restaurant_id: string | null; avoid_allergens: Allergen[]; diet: Diet | null; max_total: number | null }

export async function getCart(db: Db, user: User) {
  const [row] = await db.query<CartRow>('select restaurant_id, avoid_allergens, diet, max_total from carts where user_id = $1', [user.id]);
  const lines = await db.query<Dish & { quantity: number }>(
    `select ${DISH_COLUMNS}, c.quantity from cart_items c join dishes on dishes.id = c.dish_id
     where c.user_id = $1 order by c.position`, [user.id],
  );
  const restaurant = row?.restaurant_id && lines.length ? await findRestaurant(db, row.restaurant_id) : null;
  const rules = tighten(user, { diet: row?.diet, allergens: row?.avoid_allergens });
  const total = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const budget = row?.max_total ?? user.budget;

  // Rechecked on every read: the profile, the menu or the restaurant may have changed
  // since a dish was added. Any issue stops the order at preview and at placement.
  const issues = lines.flatMap((l) =>
    blocksFor(l, rules).map((b) => ({ code: b.code as string, message: `${l.name} ${b.reason}` })),
  );
  if (restaurant && !restaurant.is_open) issues.push({ code: 'RESTAURANT_CLOSED', message: `${restaurant.name} is closed` });
  if (restaurant && distanceKm(restaurant, user) > MAX_DELIVERY_KM) {
    issues.push({ code: 'OUT_OF_DELIVERY_AREA', message: `${restaurant.name} (${restaurant.city}) is too far from your address in ${user.city}` });
  }

  return {
    restaurant: restaurant && { restaurant_id: restaurant.id, name: restaurant.name, city: restaurant.city },
    items: lines.map((l) => ({
      dish_id: l.id, name: l.name, quantity: l.quantity, unit_price: l.price, line_total: l.price * l.quantity,
      veg_type: l.veg_type, spice_level: l.spice_level, allergens: l.allergens,
    })),
    total,
    budget,
    over_budget: budget !== null && total > budget,
    needs_second_confirmation: secondConfirmReasons(total, budget).length > 0,
    eta_minutes: restaurant ? etaMinutes(Math.max(...lines.map((l) => l.prep_minutes)), restaurant, user) : null,
    active_rules: { diet: rules.diet, avoid_allergens: rules.allergens },
    issues,
  };
}
export type Cart = Awaited<ReturnType<typeof getCart>>;

/** Fingerprint of what the user saw. If any of it changes, their yes no longer counts. */
export const cartHash = (cart: Cart, user: User): string =>
  createHash('sha256')
    .update(JSON.stringify([cart.restaurant?.restaurant_id, cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]), cart.budget, user.address, user.lat, user.lng]))
    .digest('hex');

function assertAllowed(dish: Dish, restaurant: Restaurant, rules: FoodRules): void {
  if (!restaurant.is_open) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders`, 409);
  const [block] = blocksFor(dish, rules);
  if (block) {
    throw new AppError(
      block.code === 'ALLERGEN' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      `${dish.name} was not added: it is ${block.reason.startsWith('contains') ? `unsafe because it ${block.reason}` : block.reason}. Offer an alternative; this cannot be overridden.`,
      422,
    );
  }
}

async function findDish(db: Db, id: string): Promise<Dish> {
  const [dish] = await db.query<Dish>(`select ${DISH_COLUMNS} from dishes where id = $1`, [id]);
  if (!dish) throw new AppError('DISH_NOT_FOUND', `No dish with id ${id}`, 404);
  return dish;
}

export async function addToCart(
  db: Db, user: User,
  input: { dish_id: string; quantity?: number; replace_cart?: boolean } & OrderConstraints,
): Promise<Cart> {
  return db.tx(async (tx) => {
    await tx.query('insert into carts (user_id) values ($1) on conflict do nothing', [user.id]);
    const [cart] = await tx.query<CartRow>('select restaurant_id, avoid_allergens, diet, max_total from carts where user_id = $1 for update', [user.id]);
    const dish = await findDish(tx, input.dish_id);
    const restaurant = await findRestaurant(tx, dish.restaurant_id);

    const avoid = [...new Set([...cart!.avoid_allergens, ...(input.avoid_allergens ?? [])])];
    const diet = input.diet ?? cart!.diet;
    assertAllowed(dish, restaurant, tighten(user, { diet, allergens: avoid }));

    if (cart!.restaurant_id && cart!.restaurant_id !== restaurant.id) {
      const [{ n } = { n: 0 }] = await tx.query<{ n: number }>('select count(*)::int as n from cart_items where user_id = $1', [user.id]);
      if (n > 0 && !input.replace_cart) {
        const current = await findRestaurant(tx, cart!.restaurant_id);
        throw new AppError(
          'DIFFERENT_RESTAURANT',
          `The cart has items from ${current.name}. An order comes from one restaurant. Ask the user, then retry with replace_cart: true to start a new cart from ${restaurant.name}.`,
          409,
        );
      }
      await tx.query('delete from cart_items where user_id = $1', [user.id]);
    }
    const added = await tx.query(
      `insert into cart_items as c (user_id, dish_id, quantity) values ($1, $2, $3)
       on conflict (user_id, dish_id) do update set quantity = c.quantity + excluded.quantity
       where c.quantity + excluded.quantity <= ${MAX_QUANTITY} returning dish_id`,
      [user.id, dish.id, input.quantity ?? 1],
    );
    if (!added.length) throw new AppError('QUANTITY_LIMIT', `At most ${MAX_QUANTITY} of one dish per order`);
    await tx.query(
      'update carts set restaurant_id = $2, avoid_allergens = $3, diet = $4, max_total = $5 where user_id = $1',
      [user.id, restaurant.id, avoid, diet, input.max_total ?? cart!.max_total],
    );
    return getCart(tx, user);
  });
}

/** Sets the exact quantity of a dish already in the cart; 0 removes it. */
export async function updateCartItem(db: Db, user: User, dishId: string, quantity: number): Promise<Cart> {
  const changed = quantity === 0
    ? await db.query('delete from cart_items where user_id = $1 and dish_id = $2 returning dish_id', [user.id, dishId])
    : await db.query('update cart_items set quantity = $3 where user_id = $1 and dish_id = $2 returning dish_id', [user.id, dishId, quantity]);
  if (!changed.length) throw new AppError('NOT_IN_CART', `Dish ${dishId} is not in the cart`, 404);
  return getCart(db, user);
}

export async function clearCart(db: Db, user: User): Promise<Cart> {
  await db.query('delete from carts where user_id = $1', [user.id]);
  return getCart(db, user);
}
