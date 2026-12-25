import { previewOrder } from '@/lib/core/orders';
import { json, userRoute } from '@/lib/http';

export const POST = userRoute(async ({ db, user }) => json(await previewOrder(db, user)));
