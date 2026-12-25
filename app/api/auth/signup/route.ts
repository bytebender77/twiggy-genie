import { issueToken, signUp, signupSchema } from '@/lib/core/users';
import { body, json, limitByIp, publicRoute, setSession } from '@/lib/http';

export const POST = publicRoute(async (ctx) => {
  await limitByIp(ctx, 'signup', 10);
  const user = await signUp(ctx.db, await body(ctx.req, signupSchema));
  await setSession(await issueToken(ctx.db, user.id, 'session'));
  return json({ user }, 201);
});
