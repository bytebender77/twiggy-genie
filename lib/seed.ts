import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from './db';

// Names do reach the model, so they must look like names: short, no punctuation
// that could carry a sentence. The free-text `description` is stored but never sent.
const safeName = z.string().regex(/^[\p{L}\p{N} '&()-]{1,60}$/u);

const restaurantRow = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: safeName,
  city: safeName,
  cuisine: safeName,
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string().regex(/^\d\d:\d\d-\d\d:\d\d$/),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishRow = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string(),
  name: safeName,
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'])),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});

const load = (file: string) => JSON.parse(readFileSync(path.join(process.cwd(), 'data', file), 'utf8'));

/** Loads the dataset, one JSON parameter per table. Safe to run repeatedly. */
export async function seed(db: Db): Promise<void> {
  const restaurants = z.array(restaurantRow).parse(load('restaurants.json'));
  const dishes = z.array(dishRow).parse(load('dishes.json'));

  await db.query(
    `insert into restaurants
     select * from jsonb_to_recordset($1::jsonb) as r(
       id text, name text, city text, cuisine text, description text, lat float8, lng float8,
       rating float8, open_hours text, is_open boolean, price_band int)
     on conflict (id) do update set
       name = excluded.name, city = excluded.city, cuisine = excluded.cuisine,
       description = excluded.description, lat = excluded.lat, lng = excluded.lng,
       rating = excluded.rating, open_hours = excluded.open_hours,
       is_open = excluded.is_open, price_band = excluded.price_band`,
    [JSON.stringify(restaurants)],
  );
  await db.query(
    `insert into dishes
     select id, restaurant_id, name, veg_type, jain_friendly, spice_level,
            array(select jsonb_array_elements_text(allergens)), price, prep_minutes, rating
     from jsonb_to_recordset($1::jsonb) as d(
       id text, restaurant_id text, name text, veg_type text, jain_friendly boolean,
       spice_level int, allergens jsonb, price int, prep_minutes int, rating float8)
     on conflict (id) do update set
       restaurant_id = excluded.restaurant_id, name = excluded.name, veg_type = excluded.veg_type,
       jain_friendly = excluded.jain_friendly, spice_level = excluded.spice_level,
       allergens = excluded.allergens, price = excluded.price,
       prep_minutes = excluded.prep_minutes, rating = excluded.rating`,
    [JSON.stringify(dishes)],
  );
}
