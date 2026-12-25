import { userForToken } from '@/lib/core/users';
import { getDb } from '@/lib/db';
import { bearer, errorResponse, json } from '@/lib/http';
import { handleMcp } from '@/lib/mcp/handler';

export const maxDuration = 60;

// Any origin may call this: access needs a bearer token, and cookies are never read here.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, *',
  'access-control-expose-headers': 'mcp-session-id, www-authenticate',
};

async function serve(req: Request): Promise<Response> {
  let res: Response;
  try {
    const db = await getDb();
    const token = bearer(req);
    const user = token && (await userForToken(db, token));
    res = user
      ? await handleMcp(db, user, req)
      : json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing or invalid bearer token' } }, 401, { 'www-authenticate': 'Bearer realm="twiggy"' });
  } catch (err) {
    res = errorResponse(err);
  }
  const headers = new Headers(res.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(res.body, { status: res.status, headers });
}

export { serve as GET, serve as POST, serve as DELETE };
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
