import { createGuest, evalProfileSchema, issueToken } from '@/lib/core/users';
import { body, json, limitByIp, publicRoute, setSession } from '@/lib/http';

/** One-click demo: a fresh private user with the chosen profile. */
export const POST = publicRoute(async (ctx) => {
  await limitByIp(ctx, 'demo', 10);
  const user = await createGuest(ctx.db, await body(ctx.req, evalProfileSchema), 'Guest');
  await setSession(await issueToken(ctx.db, user.id, 'session'));
  return json({ user }, 201);
});
