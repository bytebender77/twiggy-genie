import { createGuest, evalProfileSchema, issueToken } from '@/lib/core/users';
import { body, json, limitByIp, publicRoute } from '@/lib/http';

/** Required contract: a fresh user with this profile and an MCP bearer token for it. */
export const POST = publicRoute(async (ctx) => {
  await limitByIp(ctx, 'eval', 120);
  const user = await createGuest(ctx.db, await body(ctx.req, evalProfileSchema));
  return json({ token: await issueToken(ctx.db, user.id, 'mcp') }, 201);
});
