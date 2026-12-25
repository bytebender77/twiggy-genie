import { profileSchema, updateProfile } from '@/lib/core/users';
import { body, json, userRoute } from '@/lib/http';

export const GET = userRoute(async ({ user }) => json({ user }));
export const PUT = userRoute(async ({ db, req, user }) => json({ user: await updateProfile(db, user.id, await body(req, profileSchema)) }));
