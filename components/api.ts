import type { Order } from '@/lib/core/orders';
import type { User } from '@/lib/core/users';

export type { Cart } from '@/lib/core/cart';
export type { Order, Preview } from '@/lib/core/orders';
export type { GenieEvent, TraceStep } from '@/lib/agent/genie';
export type { User };

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? 'Something went wrong. Try again.');
  return data as T;
}

/** Sends one message and yields Genie's events as they arrive. */
export async function* streamChat(message: string): AsyncGenerator<import('@/lib/agent/genie').GenieEvent | { type: 'error'; message: string }> {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error?.message ?? 'Genie is not reachable. Try again.');
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const events = buffer.split('\n\n');
    buffer = events.pop()!; // the last piece may be incomplete
    for (const e of events) yield JSON.parse(e.slice('data: '.length));
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const isLive = (o: Order | null | undefined) => Boolean(o && !['DELIVERED', 'CANCELLED'].includes(o.status));

export const STATUS_TEXT: Record<Order['status'], string> = {
  PLACED: 'Order placed', ACCEPTED: 'Restaurant accepted', PREPARING: 'Being prepared',
  OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', CANCELLED: 'Cancelled',
};
