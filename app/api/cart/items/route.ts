import { z } from 'zod';
import { addToCart, MAX_QUANTITY, updateCartItem } from '@/lib/core/cart';
import { ALLERGENS, DIETS } from '@/lib/core/guardrails';
import { body, json, userRoute } from '@/lib/http';

const addSchema = z.object({
  dish_id: z.string().max(10),
  quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1),
  replace_cart: z.boolean().optional(),
  avoid_allergens: z.array(z.enum(ALLERGENS)).optional(),
  diet: z.enum(DIETS).optional(),
  max_total: z.number().int().positive().optional(),
});
const updateSchema = z.object({ dish_id: z.string().max(10), quantity: z.number().int().min(0).max(MAX_QUANTITY) });

export const POST = userRoute(async ({ db, req, user }) => json(await addToCart(db, user, await body(req, addSchema)), 201));
export const PATCH = userRoute(async ({ db, req, user }) => {
  const { dish_id, quantity } = await body(req, updateSchema);
  return json(await updateCartItem(db, user, dish_id, quantity));
});
