import { z } from 'zod';
import { searchFiltersSchema, searchRestaurants } from '@/lib/core/catalogue';
import { json, userRoute } from '@/lib/http';

// Query strings are text, so convert before applying the same schema the MCP tool uses.
const flag = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
const querySchema = z.object({
  ...searchFiltersSchema.shape,
  veg_only: flag,
  include_closed: flag,
  min_price: z.coerce.number().min(0).optional(),
  max_price: z.coerce.number().min(0).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().min(1).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const GET = userRoute(async ({ db, req, user }) =>
  json(await searchRestaurants(db, user, querySchema.parse(Object.fromEntries(new URL(req.url).searchParams)))));
