import { cancelOrder } from '@/lib/core/orders';
import { json, userRoute } from '@/lib/http';

export const POST = userRoute(async ({ db, user, params }) => json(await cancelOrder(db, user, params.id)));
