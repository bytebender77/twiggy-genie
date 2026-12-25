/**
 * Food-safety rules. Pure functions with no database or model, so every path that
 * can put a dish in a cart (REST, MCP, Genie) goes through the same few lines.
 */
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Strictest first. Each diet's food is a subset of the next one's. */
export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export interface FoodRules { diet: Diet; allergens: Allergen[] }

export interface DishFacts {
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: Allergen[];
}

const ALLERGEN_ALIASES: Record<string, Allergen[]> = {
  peanut: ['peanut'], groundnut: ['peanut'], mungfali: ['peanut'], moongphali: ['peanut'],
  nut: ['peanut', 'tree_nut'], 'tree nut': ['tree_nut'], cashew: ['tree_nut'], kaju: ['tree_nut'],
  almond: ['tree_nut'], badam: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], doodh: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], soy: ['soy'], soya: ['soy'],
  egg: ['egg'], anda: ['egg'], shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'],
  crab: ['shellfish'], jhinga: ['shellfish'],
};

/** Maps a word ("Peanuts", "tree-nut", "milk") to dataset allergens; undefined if unknown. */
export function parseAllergen(input: string): Allergen[] | undefined {
  const key = input.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/([^s])s$/, '$1');
  return ALLERGEN_ALIASES[key];
}

export function parseDiet(input: string): Diet | undefined {
  const key = input.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const aliases: Record<string, Diet> = {
    veg: 'veg', vegetarian: 'veg', jain: 'jain', eggetarian: 'eggetarian', egg: 'eggetarian',
    nonveg: 'nonveg', nonvegetarian: 'nonveg',
  };
  return aliases[key];
}

const DIET_ALLOWS: Record<Diet, (d: DishFacts) => boolean> = {
  jain: (d) => d.veg_type === 'veg' && d.jain_friendly,
  veg: (d) => d.veg_type === 'veg',
  eggetarian: (d) => d.veg_type !== 'nonveg',
  nonveg: () => true,
};

/** Combines rule sets so that the result is at least as strict as each input. */
export function tighten(base: FoodRules, extra: { diet?: Diet | null; allergens?: Allergen[] }): FoodRules {
  const stricter = extra.diet && DIETS.indexOf(extra.diet) < DIETS.indexOf(base.diet);
  return {
    diet: stricter ? extra.diet! : base.diet,
    allergens: [...new Set([...base.allergens, ...(extra.allergens ?? [])])],
  };
}

export interface Block { code: 'ALLERGEN' | 'DIET'; reason: string }

/** Why this dish is unsafe for these rules. Empty means it is allowed. */
export function blocksFor(dish: DishFacts, rules: FoodRules): Block[] {
  const blocks: Block[] = dish.allergens
    .filter((a) => rules.allergens.includes(a))
    .map((a) => ({ code: 'ALLERGEN', reason: `contains ${a.replace('_', ' ')}` }));
  if (!DIET_ALLOWS[rules.diet](dish)) {
    blocks.push({ code: 'DIET', reason: `not suitable for a ${rules.diet} diet` });
  }
  return blocks;
}

export const HIGH_VALUE_LIMIT = 2000;

export type ConfirmReason = 'ABOVE_2000' | 'OVER_BUDGET';

/** Reasons an order needs a second, separate yes. */
export function secondConfirmReasons(total: number, budget: number | null): ConfirmReason[] {
  const reasons: ConfirmReason[] = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push('ABOVE_2000');
  if (budget !== null && total > budget) reasons.push('OVER_BUDGET');
  return reasons;
}
