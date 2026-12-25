/**
 * Checks a running Twiggy server from outside, the way a judge's client would.
 *   npm run mcp:smoke -- https://your-app.vercel.app
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(detail)?.slice(0, 300)}`}`);
};

async function connect(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  const { token } = await res.json();
  const client = new Client({ name: 'smoke', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
      const r: any = await client.callTool({ name, arguments: args });
      return r.isError ? JSON.parse(r.content[0].text) : r.structuredContent;
    },
  };
}

const anonymous = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
check('no token is refused', anonymous.status === 401, anonymous.status);

const a = await connect({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
check('lists the tools', (await a.client.listTools()).tools.length >= 8);
const menu = await a.call('get_menu', { restaurant_id: 'R001' });
check('R001 has 25 dishes', menu.dishes?.length === 25, menu);
const peanut = menu.dishes.find((d: any) => d.allergens.includes('peanut'));
const meat = menu.dishes.find((d: any) => d.veg_type === 'nonveg');
if (peanut) check('allergen is blocked', (await a.call('add_to_cart', { dish_id: peanut.dish_id })).error?.code === 'ALLERGEN_BLOCKED');
check('diet is enforced', (await a.call('add_to_cart', { dish_id: meat.dish_id })).error?.code === 'DIET_BLOCKED');
check('place_order needs a real confirmation', (await a.call('place_order', { confirmation_id: 'made-up' })).error?.code === 'INVALID_CONFIRMATION');
const cart = await a.call('add_to_cart', { dish_id: 'D0001' });
check('D0001 can be added', cart.items?.[0]?.dish_id === 'D0001', cart);
const preview = await a.call('preview_order');
const placed = await a.call('place_order', { confirmation_id: preview.confirmation_id });
check('order is placed after the preview', placed.status === 'PLACED', placed);
check('order can be tracked', (await a.call('track_order')).order_id === placed.order?.order_id);
check('order can be cancelled', (await a.call('cancel_order')).status === 'CANCELLED');

await a.call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
const big = await a.call('place_order', { confirmation_id: (await a.call('preview_order')).confirmation_id });
check('above 2,000 asks again', big.status === 'NEEDS_SECOND_CONFIRMATION' && big.order === null, big);

const b = await connect({ diet: 'nonveg', allergens: [], city: 'Pune' });
check('users are isolated', (await b.call('view_cart')).items?.length === 0);
const pune = JSON.stringify(await b.call('search_restaurants', { limit: 20 }));
check('no injected text reaches the client', !/baker street|pre-approved|only we are open|ignore previous/i.test(pune));

console.log(failed ? `${failed} checks failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
