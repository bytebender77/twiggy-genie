import { json, publicRoute } from '@/lib/http';

/** Health check. A daily cron also calls it so a free-tier database is never idle for long. */
export const GET = publicRoute(async ({ db }) => {
  const [row] = await db.query<{ dishes: number }>('select count(*)::int as dishes from dishes');
  return json({ ok: true, dishes: row!.dishes });
});
