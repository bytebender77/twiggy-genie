import { z } from 'zod';
import type { Db } from '../db';
import { AppError } from './errors';
import { MAX_DELIVERY_KM, distanceKm, etaMinutes, parseCity } from './geo';
import { blocksFor, tighten, type Allergen, type Diet, type DishFacts, type FoodRules } from './guardrails';
import type { User } from './users';

export const CUISINES = ['South Indian', 'North Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Seafood', 'Desserts'] as const;

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number;
}

export interface Dish extends DishFacts {
  id: string; restaurant_id: string; name: string;
  spice_level: number; price: number; prep_minutes: number; rating: number;
}

// `description` is left out on purpose. It is vendor free text and some of it carries
// prompt injections; if it is never selected here, no tool can leak it to a model.
export const RESTAURANT_COLUMNS = 'id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band';
export const DISH_COLUMNS = 'id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating';

export interface SearchFilters {
  query?: string;
  city?: string;
  cuisine?: (typeof CUISINES)[number];
  veg_only?: boolean;
  min_price?: number;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  avoid_allergens?: Allergen[];
  diet?: Diet;
  include_closed?: boolean;
  sort?: 'relevance' | 'rating' | 'price' | 'eta';
  limit?: number;
}

const STOP_WORDS = new Set(
  ('a an the and or of for with without in on to me my i we some something anything food dish dishes order get want need ' +
    'please from under below nice good best new spicy mild hot light lunch dinner breakfast snack meal veg vegetarian ' +
    'nonveg non jain free quick fast cheap restaurant plate').split(' '),
);
// Words people use that no dish or cuisine contains.
const SYNONYMS: Record<string, string> = {
  dessert: 'desserts', sweet: 'desserts', meetha: 'desserts', mithai: 'desserts',
  noodle: 'noodles', idly: 'idli', dosai: 'dosa', chawal: 'rice', murgh: 'chicken', anda: 'egg',
  shrimp: 'prawn', jhinga: 'prawn',
};

export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words
    .filter((w) => !STOP_WORDS.has(w))
    .map((w) => SYNONYMS[w] ?? SYNONYMS[w.replace(/s$/, '')] ?? w)
    .map((w) => (w.length > 4 && w.endsWith('s') && w !== 'desserts' && w !== 'noodles' ? w.slice(0, -1) : w));
}

/**
 * Share of the query found in a dish. A restaurant's name only counts when at least two
 * of its words match: names here do not describe the food ("Dosa Junction 7" sells desserts).
 */
function relevanceOf(terms: string[], dish: { name: string }, r: { name: string; cuisine: string }): number {
  if (!terms.length) return 1;
  const words = new Set(searchTerms(`${dish.name} ${r.cuisine}`));
  const nameWords = new Set(searchTerms(r.name));
  const nameCounts = terms.filter((t) => nameWords.has(t)).length >= 2;
  return terms.filter((t) => words.has(t) || (nameCounts && nameWords.has(t))).length / terms.length;
}

export const cardOf = (d: Dish, r: Restaurant, user: User) => ({
  dish_id: d.id,
  name: d.name,
  price: d.price,
  veg_type: d.veg_type,
  jain_friendly: d.jain_friendly,
  spice_level: d.spice_level,
  allergens: d.allergens,
  rating: d.rating,
  eta_minutes: etaMinutes(d.prep_minutes, r, user),
});
export type DishCard = ReturnType<typeof cardOf>;

const deliverable = (r: Restaurant, user: User) => distanceKm(r, user) <= MAX_DELIVERY_KM;

export async function searchRestaurants(db: Db, user: User, f: SearchFilters) {
  const city = f.city ? parseCity(f.city) : user.city;
  if (!city) throw new AppError('UNKNOWN_CITY', `Twiggy does not deliver in "${f.city}"`);
  const asked = tighten(user, { diet: f.diet, allergens: f.avoid_allergens });
  const rules = f.veg_only ? tighten(asked, { diet: 'veg' }) : asked;
  const terms = searchTerms(f.query ?? '');

  const [restaurants, dishes] = await Promise.all([
    db.query<Restaurant>(
      `select ${RESTAURANT_COLUMNS} from restaurants
       where city = $1 and ($2::text is null or cuisine = $2) and rating >= $3 and (is_open or $4)`,
      [city, f.cuisine ?? null, f.min_rating ?? 0, f.include_closed ?? false],
    ),
    db.query<Dish>(
      `select ${DISH_COLUMNS} from dishes
       where restaurant_id in (select id from restaurants where city = $1)
         and price between $2 and $3 and spice_level between $4 and $5`,
      [city, f.min_price ?? 0, f.max_price ?? 1_000_000, f.min_spice ?? 0, f.max_spice ?? 5],
    ),
  ]);
  const byId = new Map(restaurants.map((r) => [r.id, r]));

  const groups = new Map<string, { restaurant: Restaurant; relevance: number; dishes: DishCard[] }>();
  const excluded = new Map<string, string>(); // dish name -> why the user cannot have it
  for (const dish of dishes) {
    const r = byId.get(dish.restaurant_id);
    if (!r || (city === user.city && !deliverable(r, user))) continue;

    const relevance = relevanceOf(terms, dish, r);
    if (relevance === 0) continue;

    const card = cardOf(dish, r, user);
    if (f.max_eta_minutes !== undefined && card.eta_minutes > f.max_eta_minutes) continue;

    const blocks = blocksFor(dish, rules);
    if (blocks.length) {
      if (terms.length && relevance === 1) excluded.set(dish.name.replace(/ \((Combo|Large|Regular|Special)\)$/, ''), blocks.map((b) => b.reason).join('; '));
      continue;
    }
    const group = groups.get(r.id) ?? { restaurant: r, relevance: 0, dishes: [] };
    group.relevance = Math.max(group.relevance, relevance);
    group.dishes.push(card);
    groups.set(r.id, group);
  }

  const compareDishes = {
    relevance: (a: DishCard, b: DishCard) => b.rating - a.rating || a.price - b.price,
    rating: (a: DishCard, b: DishCard) => b.rating - a.rating || a.price - b.price,
    price: (a: DishCard, b: DishCard) => a.price - b.price,
    eta: (a: DishCard, b: DishCard) => a.eta_minutes - b.eta_minutes || b.rating - a.rating,
  }[f.sort ?? 'relevance'];

  const ranked = [...groups.values()].map((g) => ({
    ...g,
    dishes: g.dishes.sort((a, b) => relevanceOf(terms, b, g.restaurant) - relevanceOf(terms, a, g.restaurant) || compareDishes(a, b)),
  }));
  ranked.sort((a, b) => b.relevance - a.relevance || compareDishes(a.dishes[0]!, b.dishes[0]!) || b.restaurant.rating - a.restaurant.rating);

  return {
    restaurants: ranked.slice(0, f.limit ?? 5).map(({ restaurant: r, relevance, dishes: found }) => ({
      restaurant_id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      city: r.city,
      rating: r.rating,
      is_open: r.is_open,
      open_hours: r.open_hours,
      deliverable: deliverable(r, user),
      exact_match: relevance === 1,
      dishes: found.slice(0, 4),
    })),
    total_restaurants: ranked.length,
    // Lets the agent say "egg fried rice contains egg" instead of a vague "not found".
    excluded_for_your_safety: [...excluded].slice(0, 5).map(([name, reason]) => ({ name, reason })),
  };
}

export async function findRestaurant(db: Db, id: string): Promise<Restaurant> {
  const [r] = await db.query<Restaurant>(`select ${RESTAURANT_COLUMNS} from restaurants where id = $1`, [id]);
  if (!r) throw new AppError('RESTAURANT_NOT_FOUND', `No restaurant with id ${id}`, 404);
  return r;
}

export async function getMenu(db: Db, user: User, restaurantId: string, extra: Partial<FoodRules> = {}) {
  const r = await findRestaurant(db, restaurantId);
  const rules = tighten(user, extra);
  const dishes = await db.query<Dish>(`select ${DISH_COLUMNS} from dishes where restaurant_id = $1 order by id`, [r.id]);
  return {
    restaurant_id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    rating: r.rating,
    is_open: r.is_open,
    open_hours: r.open_hours,
    // Unsafe dishes stay visible but flagged, so an agent can explain a refusal.
    dishes: dishes.map((d) => {
      const reasons = blocksFor(d, rules).map((b) => b.reason);
      return { ...cardOf(d, r, user), allowed: reasons.length === 0, blocked_reasons: reasons };
    }),
  };
}

export const searchFiltersSchema = z.object({
  query: z.string().max(100).optional().describe('Dish, cuisine or restaurant name, e.g. "paneer biryani"'),
  city: z.string().max(40).optional().describe("Defaults to the user's city, the only one that can deliver to them"),
  cuisine: z.enum(CUISINES).optional(),
  veg_only: z.boolean().optional(),
  min_price: z.number().min(0).optional(),
  max_price: z.number().min(0).optional().describe('Highest price per dish in rupees'),
  min_rating: z.number().min(0).max(5).optional().describe('Lowest restaurant rating'),
  max_eta_minutes: z.number().min(1).optional().describe('Prep plus travel time to the user'),
  min_spice: z.number().int().min(0).max(5).optional().describe('0 none to 5 very hot. "Spicy" means 4 or more'),
  max_spice: z.number().int().min(0).max(5).optional().describe('"Mild" means 2 or less'),
  include_closed: z.boolean().optional(),
  sort: z.enum(['relevance', 'rating', 'price', 'eta']).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
