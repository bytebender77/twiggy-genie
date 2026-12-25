import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError } from './errors';
import { CITIES, distanceKm, parseCity, type City } from './geo';
import { ALLERGENS, parseAllergen, parseDiet, type Allergen, type Diet } from './guardrails';

export interface User {
  id: string;
  email: string | null;
  name: string;
  address: string;
  city: City;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: Allergen[];
  budget: number | null;
}

const USER_COLUMNS = 'u.id, u.email, u.name, u.address, u.city, u.lat, u.lng, u.diet, u.allergens, u.budget';

// An allergen we have no data for is rejected, not stored: silently accepting it
// would promise a protection the dataset cannot give.
const allergenList = z.array(z.string()).max(20).transform((values, ctx) => {
  const known = values.flatMap((value) => {
    const parsed = parseAllergen(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: `We cannot check for "${value}". Supported: ${ALLERGENS.join(', ')}` });
    }
    return parsed ?? [];
  });
  return [...new Set(known)];
});

const diet = z.string().transform((value, ctx) => {
  const parsed = parseDiet(value);
  if (!parsed) ctx.addIssue({ code: 'custom', message: 'Diet must be veg, jain, eggetarian or nonveg' });
  return parsed as Diet;
});

const city = z.string().transform((value, ctx) => {
  const parsed = parseCity(value);
  if (!parsed) ctx.addIssue({ code: 'custom', message: `City must be one of ${Object.keys(CITIES).join(', ')}` });
  return parsed as City;
});

export const profileSchema = z.object({
  name: z.string().trim().min(1).max(60),
  address: z.string().trim().min(3).max(200),
  city,
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet,
  allergens: allergenList.default([]),
  budget: z.number().int().positive().max(100_000).nullish(),
});

export const signupSchema = profileSchema.extend({
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(8, 'Password needs at least 8 characters').max(200),
});

export const loginSchema = z.object({
  email: z.string().max(200).transform((e) => e.trim().toLowerCase()),
  password: z.string().max(200),
});

export const evalProfileSchema = z.object({
  diet: diet.default('nonveg'),
  allergens: allergenList.default([]),
  city: city.default('Bengaluru'),
  budget: z.number().positive().transform(Math.floor).nullish(),
});

type Profile = z.output<typeof profileSchema>;

/** Uses the shared location if it is really in the chosen city, else the city centre. */
function locate(p: Pick<Profile, 'city' | 'lat' | 'lng'>) {
  const centre = CITIES[p.city];
  if (p.lat === undefined || p.lng === undefined) return centre;
  const point = { lat: p.lat, lng: p.lng };
  if (distanceKm(point, centre) > 40) throw new AppError('LOCATION_MISMATCH', `That location is not in ${p.city}`);
  return point;
}

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

async function insertUser(db: Db, p: Profile, login?: { email: string; hash: string }): Promise<User> {
  const { lat, lng } = locate(p);
  const rows = await db.query<User>(
    `insert into users as u (id, email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (email) do nothing returning ${USER_COLUMNS}`,
    [randomUUID(), login?.email ?? null, login?.hash ?? null, p.name, p.address, p.city, lat, lng, p.diet, p.allergens, p.budget ?? null],
  );
  if (!rows[0]) throw new AppError('EMAIL_TAKEN', 'An account with that email already exists', 409);
  return rows[0];
}

export async function signUp(db: Db, input: z.output<typeof signupSchema>): Promise<User> {
  return insertUser(db, input, { email: input.email, hash: await hashPassword(input.password) });
}

/** A throwaway user with no login, for the eval endpoint and the "try a demo" button. */
export function createGuest(db: Db, p: z.output<typeof evalProfileSchema>, name = 'Eval user'): Promise<User> {
  return insertUser(db, { ...p, name, address: `1 Test Street, ${p.city}` });
}

const UNKNOWN_USER_HASH = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

export async function logIn(db: Db, input: z.output<typeof loginSchema>): Promise<User> {
  const [row] = await db.query<User & { password_hash: string }>(
    `select ${USER_COLUMNS}, u.password_hash from users u where u.email = $1`, [input.email],
  );
  // Hash even when the email is unknown, so response time does not reveal who has an account.
  const ok = await verifyPassword(input.password, row?.password_hash ?? UNKNOWN_USER_HASH);
  if (!row || !ok) throw new AppError('BAD_LOGIN', 'Wrong email or password', 401);
  const { password_hash: _, ...user } = row;
  return user;
}

export async function updateProfile(db: Db, userId: string, p: Profile): Promise<User> {
  const { lat, lng } = locate(p);
  const [user] = await db.query<User>(
    `update users as u set name=$2, address=$3, city=$4, lat=$5, lng=$6, diet=$7, allergens=$8, budget=$9
     where u.id = $1 returning ${USER_COLUMNS}`,
    [userId, p.name, p.address, p.city, lat, lng, p.diet, p.allergens, p.budget ?? null],
  );
  return user!;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const TOKEN_DAYS = { session: 30, mcp: 90 } as const;

export async function issueToken(db: Db, userId: string, kind: keyof typeof TOKEN_DAYS): Promise<string> {
  const token = `twg_${randomBytes(32).toString('base64url')}`;
  await db.query(
    `insert into tokens (token_hash, user_id, kind, expires_at) values ($1,$2,$3, now() + make_interval(days => $4))`,
    [sha256(token), userId, kind, TOKEN_DAYS[kind]],
  );
  return token;
}

export async function userForToken(db: Db, token: string): Promise<User | undefined> {
  const [user] = await db.query<User>(
    `select ${USER_COLUMNS} from tokens t join users u on u.id = t.user_id
     where t.token_hash = $1 and t.expires_at > now()`,
    [sha256(token)],
  );
  return user;
}

export const revokeToken = (db: Db, token: string) =>
  db.query('delete from tokens where token_hash = $1', [sha256(token)]);

export async function rateLimit(db: Db, bucket: string, max: number, windowSeconds: number): Promise<void> {
  const [row] = await db.query<{ count: number }>(
    `insert into rate_limits as r (bucket, count, reset_at) values ($1, 1, now() + make_interval(secs => $2))
     on conflict (bucket) do update set
       count = case when r.reset_at < now() then 1 else r.count + 1 end,
       reset_at = case when r.reset_at < now() then excluded.reset_at else r.reset_at end
     returning count`,
    [bucket, windowSeconds],
  );
  if (row!.count > max) throw new AppError('RATE_LIMITED', 'Too many requests. Try again in a minute.', 429);
}
