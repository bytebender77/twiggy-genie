import { trackOrder } from '@/lib/core/orders';
import { json, userRoute } from '@/lib/http';

export const GET = userRoute(async ({ db, user, params }) => json(await trackOrder(db, user, params.id)));
