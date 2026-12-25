import { getMenu } from '@/lib/core/catalogue';
import { json, userRoute } from '@/lib/http';

export const GET = userRoute(async ({ db, user, params }) => json(await getMenu(db, user, params.id!)));
