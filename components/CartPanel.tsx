'use client';

import { useState } from 'react';
import { api, isLive, rupees, STATUS_TEXT, type Cart, type Order, type User } from './api';

const STEPS: Order['status'][] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export const allergenName = (a: string) => a.replace('_', ' ');
export const DIET_TEXT = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Eats everything' } as const;

function Tracker({ order, setOrder }: { order: Order; setOrder: (o: Order | null) => void }) {
  const [error, setError] = useState('');
  const reached = STEPS.indexOf(order.status);
  const cancel = () => api<Order>(`/api/orders/${order.order_id}/cancel`, 'POST', {}).then(setOrder, (e: Error) => setError(e.message));
  return (
    <section className="tracker" aria-label="Current order">
      <h2>{STATUS_TEXT[order.status]}</h2>
      <p>{order.restaurant.name}, {rupees(order.total)}{isLive(order) && `, about ${order.minutes_left} min to go`}</p>
      {order.status !== 'CANCELLED' && (
        <ol>{STEPS.map((s, i) => <li key={s} className={i <= reached ? 'reached' : ''} aria-current={i === reached ? 'step' : undefined}>{STATUS_TEXT[s]}</li>)}</ol>
      )}
      {error && <p role="alert" className="warn">{error}</p>}
      {order.can_cancel ? <button onClick={cancel}>Cancel order</button> : !isLive(order) && <button onClick={() => setOrder(null)}>Dismiss</button>}
    </section>
  );
}

interface Props {
  user: User;
  cart: Cart | null;
  setCart: (c: Cart) => void;
  order: Order | null;
  setOrder: (o: Order | null) => void;
  editProfile: () => void;
}

export function CartPanel({ user, cart, setCart, order, setOrder, editProfile }: Props) {
  const [error, setError] = useState('');
  const change = (dish_id: string, quantity: number) =>
    api<Cart>('/api/cart/items', 'PATCH', { dish_id, quantity }).then((c) => { setCart(c); setError(''); }, (e: Error) => setError(e.message));
  const share = cart?.budget ? Math.min(100, (cart.total / cart.budget) * 100) : 0;

  return (
    <aside className="side">
      {order && <Tracker order={order} setOrder={setOrder} />}
      <section className="cart" aria-label="Your cart">
        <h2>Your cart</h2>
        {!cart?.items.length ? (
          <p className="empty">Nothing here yet. Tell Genie what you feel like eating.</p>
        ) : (
          <>
            <p className="from">{cart.restaurant?.name}, about {cart.eta_minutes} min</p>
            <ul>
              {cart.items.map((i) => (
                <li key={i.dish_id}>
                  <span className={`mark ${i.veg_type}`} role="img" aria-label={i.veg_type === 'veg' ? 'Vegetarian' : i.veg_type === 'egg' ? 'Contains egg' : 'Non-vegetarian'} />
                  <div>
                    <strong>{i.name}</strong>
                    <small>{i.allergens.length ? `Contains ${i.allergens.map(allergenName).join(', ')}` : 'No listed allergens'}</small>
                  </div>
                  <div className="qty">
                    <button aria-label={`One less ${i.name}`} onClick={() => change(i.dish_id, i.quantity - 1)}>−</button>
                    <span>{i.quantity}</span>
                    <button aria-label={`One more ${i.name}`} onClick={() => change(i.dish_id, i.quantity + 1)}>+</button>
                  </div>
                  <span className="price">{rupees(i.line_total)}</span>
                </li>
              ))}
            </ul>
            <p className="total"><span>Total</span><strong>{rupees(cart.total)}</strong></p>
            {cart.budget && (
              <div className={`budget ${cart.over_budget ? 'over' : ''}`}>
                <div><i style={{ width: `${share}%` }} /></div>
                <small>{cart.over_budget ? `${rupees(cart.total - cart.budget)} over your ${rupees(cart.budget)} budget` : `${rupees(cart.budget - cart.total)} left of ${rupees(cart.budget)}`}</small>
              </div>
            )}
            {cart.issues.map((i) => <p key={i.message} className="warn" role="alert">{i.message}</p>)}
          </>
        )}
        {error && <p className="warn" role="alert">{error}</p>}
      </section>
      <section className="rules" aria-label="Your food rules">
        <h2>Always checked</h2>
        <p>{DIET_TEXT[cart?.active_rules.diet ?? user.diet]}. {(cart?.active_rules.avoid_allergens ?? user.allergens).length ? `Never ${(cart?.active_rules.avoid_allergens ?? user.allergens).map(allergenName).join(', ')}.` : 'No allergies set.'}</p>
        <button className="link" onClick={editProfile}>Change my profile</button>
      </section>
    </aside>
  );
}
