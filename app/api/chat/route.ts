import { z } from 'zod';
import { loadConversation, runTurn } from '@/lib/agent/genie';
import { callLlm } from '@/lib/agent/llm';
import { rateLimit } from '@/lib/core/users';
import { body, json, sse, userRoute } from '@/lib/http';

export const maxDuration = 60;

/** One chat turn, streamed as server-sent events. */
export const POST = userRoute(async ({ db, req, user }) => {
  const { message } = await body(req, z.object({ message: z.string().trim().min(1).max(500) }));
  await rateLimit(db, `chat:${user.id}`, 20, 60);
  return sse(runTurn(db, user, message, callLlm));
});

export const GET = userRoute(async ({ db, user }) => {
  const { turns } = await loadConversation(db, user);
  return json({ turns: turns.map(({ steps: _, ...visible }) => visible) });
});

export const DELETE = userRoute(async ({ db, user }) => {
  await db.query('delete from conversations where user_id = $1', [user.id]);
  return json({ ok: true });
});
