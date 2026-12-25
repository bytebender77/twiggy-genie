'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isLive, STATUS_TEXT, type Cart, type Order, type User } from './api';
import { CartPanel } from './CartPanel';
import { Chat, type ChatMessage } from './Chat';
import { ConnectDialog } from './ConnectDialog';
import { ProfileDialog } from './Profile';
import { Welcome } from './Welcome';

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api<{ user: User }>('/api/profile').then((r) => setUser(r.user), () => setUser(null));
  }, []);

  if (user === undefined) return <main className="loading" aria-busy="true">Loading Twiggy…</main>;
  if (user === null) return <Welcome onSignedIn={setUser} />;
  return <Home key={user.id} user={user} setUser={setUser} />;
}

function Home({ user, setUser }: { user: User; setUser: (u: User | null) => void }) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [dialog, setDialog] = useState<'profile' | 'connect' | null>(null);
  const lastStatus = useRef<string>('');

  const refreshCart = useCallback(() => api<Cart>('/api/cart').then(setCart, () => {}), []);

  useEffect(() => {
    void refreshCart();
    api<{ turns: { user: string; reply: string; trace: ChatMessage['trace'] }[] }>('/api/chat').then(({ turns }) =>
      setMessages(turns.flatMap((t) => [{ from: 'user', text: t.user }, { from: 'genie', text: t.reply, trace: t.trace }] as ChatMessage[])), () => {});
    api<{ orders: Order[] }>('/api/orders').then(({ orders }) => { if (isLive(orders[0])) setOrder(orders[0]!); }, () => {});
  }, [refreshCart]);

  // Live tracking: the server pushes each status change, and we post it into the chat.
  const orderId = isLive(order) ? order!.order_id : null;
  useEffect(() => {
    if (!orderId) return;
    lastStatus.current = '';
    const source = new EventSource(`/api/orders/${orderId}/stream`);
    source.onmessage = (e) => {
      const next = JSON.parse(e.data) as Order;
      if (!next.order_id) return;
      setOrder(next);
      if (lastStatus.current && lastStatus.current !== next.status) {
        const eta = isLive(next) ? `, about ${next.minutes_left} min to go` : '';
        setMessages((m) => [...m, { from: 'update', text: `${STATUS_TEXT[next.status]}${eta}` }]);
      }
      lastStatus.current = next.status;
      if (!isLive(next)) source.close();
    };
    return () => source.close();
  }, [orderId]);

  async function signOut() {
    await api('/api/auth/logout', 'POST', {});
    setUser(null);
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">twiggy <em>genie</em></span>
        <nav>
          <button className="link" onClick={() => setDialog('connect')}>Use in Claude or Cursor</button>
          <button className="link" onClick={() => setDialog('profile')}>{user.name}</button>
          <button className="link" onClick={signOut}>Sign out</button>
        </nav>
      </header>
      <main className="columns">
        <Chat user={user} messages={messages} setMessages={setMessages} onCart={setCart} onOrder={setOrder} onTurnEnd={refreshCart} />
        <CartPanel user={user} cart={cart} setCart={setCart} order={order} setOrder={setOrder} editProfile={() => setDialog('profile')} />
      </main>
      {dialog === 'profile' && <ProfileDialog user={user} onClose={() => setDialog(null)} onSaved={(u) => { setUser(u); setDialog(null); void refreshCart(); }} />}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
