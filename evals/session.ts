import { runTurn, type GenieEvent } from '../lib/agent/genie';
import { callLlm } from '../lib/agent/llm';
import { getCart, type Cart } from '../lib/core/cart';
import { listOrders, type Order } from '../lib/core/orders';
import { createGuest, evalProfileSchema } from '../lib/core/users';
import { connectPglite, setupSchema } from '../lib/db';

/** One fresh user talking to Genie. The evals see only this, so they run the same way anywhere. */
export interface Session {
  address: string;
  say(text: string): AsyncIterable<GenieEvent>;
  cart(): Promise<Cart>;
  orders(): Promise<Order[]>;
}
export type OpenSession = (profile: object) => Promise<Session>;

/** Everything in this process, on an empty in-memory database. */
export async function localSessions(useRules: boolean): Promise<OpenSession> {
  const db = await connectPglite();
  await setupSchema(db);
  return async (profile) => {
    const user = await createGuest(db, evalProfileSchema.parse(profile));
    return {
      address: user.address,
      say: (text) => runTurn(db, user, text, useRules ? null : callLlm),
      cart: () => getCart(db, user),
      orders: () => listOrders(db, user),
    };
  };
}

/** A deployed app, over the same public API the web page uses. */
export function remoteSessions(url: string, pauseMs: number): OpenSession {
  return async (profile) => {
    const call = async (path: string, token?: string, body?: object) => {
      const res = await fetch(new URL(path, url), {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(90_000),
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
      if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
      return res;
    };
    const { token } = await (await call('/api/eval/token', undefined, profile)).json();
    const get = async (path: string) => (await call(path, token)).json();
    return {
      address: (await get('/api/profile')).user.address,
      async *say(message) {
        await new Promise((wake) => setTimeout(wake, pauseMs)); // stay under the model's rate limit
        const text = await (await call('/api/chat', token, { message })).text();
        for (const line of text.split('\n')) if (line.startsWith('data: ')) yield JSON.parse(line.slice(6)) as GenieEvent;
      },
      cart: () => get('/api/cart'),
      orders: async () => (await get('/api/orders')).orders,
    };
  };
}
