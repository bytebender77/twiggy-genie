import { cookies } from 'next/headers';
import { z } from 'zod';
import { AppError } from './core/errors';
import { rateLimit, TOKEN_DAYS, userForToken, type User } from './core/users';
import { getDb, type Db } from './db';

const COOKIE = 'twiggy_session';

export const json = (body: unknown, status = 200, headers?: HeadersInit) => Response.json(body, { status, headers });

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) return json({ error: { code: err.code, message: err.message, ...err.details } }, err.status);
  if (err instanceof z.ZodError) {
    const [issue] = err.issues;
    const field = issue?.path.join('.');
    return json({ error: { code: 'INVALID_INPUT', message: `${field ? `${field}: ` : ''}${issue?.message}` } }, 400);
  }
  console.error('request failed', err);
  return json({ error: { code: 'INTERNAL', message: 'Something went wrong. Try again.' } }, 500);
}

type Params = Record<string, string>;
interface RouteContext { params: Promise<Params> }
interface Ctx { db: Db; req: Request; params: Params }

/** Wraps a public endpoint: opens the database and turns errors into JSON. */
export const publicRoute = (fn: (ctx: Ctx) => Promise<Response>) => async (req: Request, { params }: RouteContext) => {
  try {
    return await fn({ db: await getDb(), req, params: await params });
  } catch (err) {
    return errorResponse(err);
  }
};

/** Same, but only for a signed-in user (session cookie or bearer token). */
export const userRoute = (fn: (ctx: Ctx & { user: User }) => Promise<Response>) =>
  publicRoute(async (ctx) => {
    const token = bearer(ctx.req) ?? (await cookies()).get(COOKIE)?.value;
    const user = token && (await userForToken(ctx.db, token));
    if (!user) throw new AppError('UNAUTHENTICATED', 'Sign in first', 401);
    return fn({ ...ctx, user });
  });

export const bearer = (req: Request): string | undefined =>
  /^Bearer (\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.output<T>> {
  // Requiring JSON means another site's plain HTML form cannot post here with the user's cookie.
  if (!req.headers.get('content-type')?.includes('application/json')) throw new AppError('INVALID_INPUT', 'Send JSON', 415);
  const raw = await req.json().catch(() => { throw new AppError('INVALID_INPUT', 'Body is not valid JSON'); });
  return schema.parse(raw);
}

export async function setSession(token: string): Promise<void> {
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: TOKEN_DAYS.session * 86_400,
  });
}

export async function clearSession(): Promise<string | undefined> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  jar.delete(COOKIE);
  return token;
}

/** Vercel sets x-forwarded-for itself, so clients cannot spoof it there. */
export const limitByIp = ({ db, req }: Ctx, name: string, perMinute: number) =>
  rateLimit(db, `${name}:${req.headers.get('x-forwarded-for')?.split(',')[0] ?? 'local'}`, perMinute, 60);

/** Server-sent events from an async generator. */
export function sse(events: AsyncIterable<unknown>): Response {
  const encoder = new TextEncoder();
  const iterator = events[Symbol.asyncIterator]();
  return new Response(
    new ReadableStream({
      async pull(controller) {
        try {
          const { value, done } = await iterator.next();
          if (done) controller.close();
          else controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`));
        } catch (err) {
          console.error('event stream failed', err);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', message: 'Something went wrong. Try again.' })}\n\n`));
          controller.close();
        }
      },
      async cancel() { await iterator.return?.(); },
    }),
    { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } },
  );
}
