import { issueToken } from '@/lib/core/users';
import { json, userRoute } from '@/lib/http';

/** Creates an MCP token for the signed-in user. Shown once; only its hash is stored. */
export const POST = userRoute(async ({ db, user }) => json({ token: await issueToken(db, user.id, 'mcp') }, 201));
