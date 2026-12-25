import { clearCart, getCart } from '@/lib/core/cart';
import { json, userRoute } from '@/lib/http';

export const GET = userRoute(async ({ db, user }) => json(await getCart(db, user)));
export const DELETE = userRoute(async ({ db, user }) => json(await clearCart(db, user)));
