import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createGuest, evalProfileSchema, type User } from '../lib/core/users';
import { connectPglite, connectPostgres, setupSchema, type Db } from '../lib/db';
import { handleMcp } from '../lib/mcp/handler';

/** In-memory by default. Set TEST_DATABASE_URL to run the same tests on a real Postgres server. */
export async function testDb(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL;
  const db = url ? await connectPostgres(url) : await connectPglite();
  await setupSchema(db);
  return db;
}

export const makeUser = (db: Db, profile: object = {}): Promise<User> => createGuest(db, evalProfileSchema.parse(profile));

// Raw dataset, read straight from disk so tests do not trust the code under test.
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
export const RESTAURANTS: any[] = load('restaurants.json');
export const DISHES: any[] = load('dishes.json');
export const restaurantOf = (dish: any) => RESTAURANTS.find((r) => r.id === dish.restaurant_id);
export const findDish = (city: string, test: (d: any, r: any) => boolean) => {
  const dish = DISHES.find((d) => { const r = restaurantOf(d); return r.city === city && test(d, r); });
  if (!dish) throw new Error('no such dish in the dataset');
  return dish;
};

/** A real MCP client over the real HTTP handler. */
export async function mcp(db: Db, user: User, mode: 'auto' | 'legacy' = 'auto') {
  const transport = new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
    fetch: (url, init) => handleMcp(db, user, new Request(url, init)),
  });
  const client = new Client({ name: 'test', version: '1.0.0' }, mode === 'auto' ? { versionNegotiation: { mode: 'auto' } } : {});
  await client.connect(transport);
  return {
    client,
    async call(name: string, args: Record<string, unknown> = {}): Promise<any> {
      const res: any = await client.callTool({ name, arguments: args });
      if (!res.isError) return res.structuredContent;
      const text = res.content[0].text;
      try { return JSON.parse(text); } catch { return { error: { code: 'SCHEMA', message: text } }; }
    },
  };
}
