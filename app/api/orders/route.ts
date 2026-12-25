import { z } from 'zod';
import { listOrders, placeOrder } from '@/lib/core/orders';
import { body, json, userRoute } from '@/lib/http';

export const GET = userRoute(async ({ db, user }) => json({ orders: await listOrders(db, user) }));
export const POST = userRoute(async ({ db, req, user }) => {
  const { confirmation_id } = await body(req, z.object({ confirmation_id: z.string().max(60) }));
  const result = await placeOrder(db, user, confirmation_id);
  return json(result, result.status === 'PLACED' ? 201 : 202);
});
