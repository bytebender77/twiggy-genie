import { createMcpHandler } from '@modelcontextprotocol/server';
import type { Db } from '../db';
import type { User } from '../core/users';
import { buildServer } from './server';

/**
 * Stateless Streamable HTTP. A fresh server is built per request for an already
 * authenticated user, so there is no session that could leak between users.
 */
export function handleMcp(db: Db, user: User, request: Request): Promise<Response> {
  return createMcpHandler(() => buildServer(db, user)).fetch(request);
}
