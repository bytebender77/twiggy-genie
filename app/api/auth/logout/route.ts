import { revokeToken } from '@/lib/core/users';
import { clearSession, json, publicRoute } from '@/lib/http';

export const POST = publicRoute(async ({ db }) => {
  const token = await clearSession();
  if (token) await revokeToken(db, token);
  return json({ ok: true });
});
