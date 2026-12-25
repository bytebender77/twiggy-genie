import { issueToken, logIn, loginSchema } from '@/lib/core/users';
import { body, json, limitByIp, publicRoute, setSession } from '@/lib/http';

export const POST = publicRoute(async (ctx) => {
  await limitByIp(ctx, 'login', 10);
  const user = await logIn(ctx.db, await body(ctx.req, loginSchema));
  await setSession(await issueToken(ctx.db, user.id, 'session'));
  return json({ user });
});
