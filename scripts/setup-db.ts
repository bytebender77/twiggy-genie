import { getDb, setupSchema } from '../lib/db';

const db = await getDb();
await setupSchema(db);
const [counts] = await db.query<{ restaurants: number; dishes: number }>(
  'select (select count(*)::int from restaurants) as restaurants, (select count(*)::int from dishes) as dishes',
);
console.log('database ready', counts);
process.exit(0);
