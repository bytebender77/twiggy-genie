import { randomBytes } from 'node:crypto';
import type { Db } from '../db';
import { cartHash, getCart, type Cart } from './cart';
import { AppError } from './errors';
import { secondConfirmReasons, type ConfirmReason } from './guardrails';
import { STAGES, SIM_SECONDS, canCancel, minutesLeft, statusAt } from './simulator';
import type { User } from './users';

export const CONFIRMATION_MINUTES = 10;
const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString('base64url')}`;

function assertOrderable(cart: Cart): void {
  if (!cart.items.length) throw new AppError('CART_EMPTY', 'The cart is empty', 409);
  const [issue] = cart.issues;
  if (issue) throw new AppError(issue.code, `This cart cannot be ordered: ${issue.message}`, 409, { issues: cart.issues });
}

async function issueConfirmation(db: Db, user: User, cart: Cart, stage: 1 | 2) {
  // Only the newest preview can be confirmed.
  await db.query('delete from confirmations where user_id = $1 and used_at is null', [user.id]);
  const [row] = await db.query<{ id: string; expires_at: Date }>(
    `insert into confirmations (id, user_id, cart_hash, stage, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(mins => $5)) returning id, expires_at`,
    [newId('cnf'), user.id, cartHash(cart, user), stage, CONFIRMATION_MINUTES],
  );
  return { confirmation_id: row!.id, expires_at: row!.expires_at.toISOString() };
}

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;

function explain(reasons: ConfirmReason[], cart: Cart): string {
  return reasons
    .map((r) => (r === 'ABOVE_2000' ? `${rupees(cart.total)} is above ₹2,000` : `${rupees(cart.total)} is over the ${rupees(cart.budget!)} budget`))
    .join(' and ');
}

export async function previewOrder(db: Db, user: User) {
  const cart = await getCart(db, user);
  assertOrderable(cart);
  const reasons = secondConfirmReasons(cart.total, cart.budget);
  const { issues: _, ...summary } = cart;
  return {
    ...(await issueConfirmation(db, user, cart, 1)),
    ...summary,
    address: user.address,
    second_confirmation_reasons: reasons,
    next_step: reasons.length
      ? `Show this preview and warn the user that ${explain(reasons, cart)}. Wait for their yes. place_order will then ask for a second yes.`
      : 'Show this preview to the user and call place_order only after they say yes.',
  };
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

/**
 * The only way to create an order. Everything is checked again under a row lock,
 * because the preview may be minutes old and two requests may arrive together.
 */
export async function placeOrder(db: Db, user: User, confirmationId: string) {
  return db.tx(async (tx) => {
    const [conf] = await tx.query<{ cart_hash: string; stage: number; expired: boolean; used_at: Date | null; order_id: string | null }>(
      `select cart_hash, stage, expires_at <= now() as expired, used_at, order_id
       from confirmations where id = $1 and user_id = $2 for update`,
      [confirmationId, user.id],
    );
    if (!conf) throw new AppError('INVALID_CONFIRMATION', 'Unknown confirmation id. Call preview_order, show it to the user and use the id it returns.', 403);
    if (conf.used_at) throw new AppError('CONFIRMATION_USED', conf.order_id ? `Already used for order ${conf.order_id}` : 'This confirmation id was already used', 409);
    if (conf.expired) throw new AppError('CONFIRMATION_EXPIRED', 'This preview has expired. Call preview_order again.', 410);

    await tx.query('select 1 from carts where user_id = $1 for update', [user.id]);
    const cart = await getCart(tx, user);
    assertOrderable(cart);
    if (cartHash(cart, user) !== conf.cart_hash) {
      throw new AppError('CART_CHANGED', 'The cart or address changed after the preview. Call preview_order again.', 409);
    }

    const reasons = secondConfirmReasons(cart.total, cart.budget);
    if (reasons.length && conf.stage === 1) {
      const next = await issueConfirmation(tx, user, cart, 2);
      return {
        status: 'NEEDS_SECOND_CONFIRMATION' as const,
        order: null,
        ...next,
        reasons,
        message: `NOT placed: ${explain(reasons, cart)}. Ask the user again, separately. Only if they say yes again, call place_order with this new confirmation_id.`,
      };
    }

    const orderId = newId('ord');
    await tx.query(
      'insert into orders (id, user_id, restaurant_id, total, address, eta_minutes) values ($1,$2,$3,$4,$5,$6)',
      [orderId, user.id, cart.restaurant!.restaurant_id, cart.total, user.address, cart.eta_minutes],
    );
    for (const i of cart.items) {
      await tx.query('insert into order_items (order_id, dish_id, name, unit_price, quantity) values ($1,$2,$3,$4,$5)', [orderId, i.dish_id, i.name, i.unit_price, i.quantity]);
    }
    await tx.query('update confirmations set used_at = now(), order_id = $2 where id = $1', [confirmationId, orderId]);
    await tx.query('delete from carts where user_id = $1', [user.id]);
    return {
      status: 'PLACED' as const,
      order: await trackOrder(tx, user, orderId),
      message: `Order ${orderId} placed.`,
    };
  });
}

interface OrderRow {
  id: string; restaurant_id: string; restaurant_name: string; total: number; address: string;
  eta_minutes: number; placed_at: Date; cancelled_at: Date | null;
  items: { dish_id: string; name: string; unit_price: number; quantity: number }[];
}

const ORDER_SELECT = `
  select o.id, o.restaurant_id, r.name as restaurant_name, o.total, o.address, o.eta_minutes, o.placed_at, o.cancelled_at,
         (select jsonb_agg(jsonb_build_object('dish_id', i.dish_id, 'name', i.name, 'unit_price', i.unit_price, 'quantity', i.quantity) order by i.dish_id)
          from order_items i where i.order_id = o.id) as items
  from orders o join restaurants r on r.id = o.restaurant_id`;

function present(o: OrderRow) {
  const status = statusAt(o.placed_at, o.cancelled_at);
  const placed = o.placed_at.getTime();
  return {
    order_id: o.id,
    status,
    restaurant: { restaurant_id: o.restaurant_id, name: o.restaurant_name },
    items: o.items,
    total: o.total,
    address: o.address,
    eta_minutes: o.eta_minutes,
    minutes_left: status === 'CANCELLED' ? 0 : minutesLeft(o.placed_at, o.eta_minutes),
    can_cancel: canCancel(status),
    placed_at: o.placed_at.toISOString(),
    timeline: STAGES
      .map((s) => ({ status: s.status as string, at: new Date(placed + s.at * SIM_SECONDS * 1000) }))
      .filter((s) => s.at.getTime() <= (o.cancelled_at?.getTime() ?? Date.now()))
      .map((s) => ({ ...s, at: s.at.toISOString() }))
      .concat(o.cancelled_at ? [{ status: 'CANCELLED', at: o.cancelled_at.toISOString() }] : []),
  };
}
export type Order = ReturnType<typeof present>;

/** The given order, or the user's latest. Always scoped to the user. */
export async function trackOrder(db: Db, user: User, orderId?: string): Promise<Order> {
  const [row] = await db.query<OrderRow>(
    `${ORDER_SELECT} where o.user_id = $1 and ($2::text is null or o.id = $2) order by o.placed_at desc limit 1`,
    [user.id, orderId ?? null],
  );
  if (!row) throw new AppError('ORDER_NOT_FOUND', orderId ? `No order ${orderId}` : 'You have no orders yet', 404);
  return present(row);
}

export async function listOrders(db: Db, user: User, limit = 10): Promise<Order[]> {
  const rows = await db.query<OrderRow>(`${ORDER_SELECT} where o.user_id = $1 order by o.placed_at desc limit $2`, [user.id, limit]);
  return rows.map(present);
}

export async function cancelOrder(db: Db, user: User, orderId?: string): Promise<Order> {
  return db.tx(async (tx) => {
    const order = await trackOrder(tx, user, orderId);
    await tx.query('select 1 from orders where id = $1 for update', [order.order_id]);
    const current = await trackOrder(tx, user, order.order_id);
    if (!current.can_cancel) {
      throw new AppError('CANNOT_CANCEL', `Order is ${current.status}. Orders can be cancelled until the restaurant starts preparing.`, 409);
    }
    await tx.query('update orders set cancelled_at = now() where id = $1', [order.order_id]);
    return trackOrder(tx, user, order.order_id);
  });
}

/** Preference memory: the dishes this user orders most, optionally at one restaurant. */
export async function usualDishes(db: Db, user: User, restaurantName?: string) {
  const rows = await db.query<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; price: number; times_ordered: number; last_ordered: Date }>(
    `select i.dish_id, d.name, r.id as restaurant_id, r.name as restaurant_name, d.price,
            count(*)::int as times_ordered, max(o.placed_at) as last_ordered
     from order_items i
     join orders o on o.id = i.order_id and o.cancelled_at is null
     join dishes d on d.id = i.dish_id
     join restaurants r on r.id = o.restaurant_id
     where o.user_id = $1 and ($2::text is null or r.name ilike '%' || $2 || '%')
     group by i.dish_id, d.name, r.id, r.name, d.price
     order by times_ordered desc, last_ordered desc limit 5`,
    [user.id, restaurantName?.replace(/[%_\\]/g, '') ?? null],
  );
  return rows.map((r) => ({ ...r, last_ordered: r.last_ordered.toISOString() }));
}
