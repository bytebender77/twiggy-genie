import { describe, expect, it } from 'vitest';
import { blocksFor, DIETS, parseAllergen, parseDiet, secondConfirmReasons, tighten } from '../lib/core/guardrails';
import { etaMinutes, travelMinutes } from '../lib/core/geo';
import { canCancel, SIM_SECONDS, statusAt } from '../lib/core/simulator';
import { DISHES } from './helpers';

describe('diet and allergen rules over all 3,000 dishes', () => {
  it('blocks exactly the dishes each diet forbids', () => {
    for (const d of DISHES) {
      const ok = (diet: (typeof DIETS)[number]) => blocksFor(d, { diet, allergens: [] }).length === 0;
      expect(ok('veg')).toBe(d.veg_type === 'veg');
      expect(ok('eggetarian')).toBe(d.veg_type !== 'nonveg');
      expect(ok('jain')).toBe(d.veg_type === 'veg' && d.jain_friendly);
      expect(ok('nonveg')).toBe(true);
    }
  });

  it('blocks every dish that lists the allergen', () => {
    for (const d of DISHES) for (const a of ['peanut', 'dairy', 'shellfish'] as const) {
      expect(blocksFor(d, { diet: 'nonveg', allergens: [a] }).length > 0).toBe(d.allergens.includes(a));
    }
  });
});

it('tighten can add rules but never relax them', () => {
  const base = { diet: 'veg', allergens: ['peanut'] } as const;
  expect(tighten({ ...base, allergens: ['peanut'] }, { diet: 'nonveg', allergens: [] })).toEqual(base);
  expect(tighten({ ...base, allergens: ['peanut'] }, { diet: 'jain', allergens: ['soy'] })).toEqual({ diet: 'jain', allergens: ['peanut', 'soy'] });
});

it('reads everyday words for allergens and diets', () => {
  expect(parseAllergen('Peanuts')).toEqual(['peanut']);
  expect(parseAllergen('tree-nut')).toEqual(['tree_nut']);
  expect(parseAllergen('nuts')).toEqual(['peanut', 'tree_nut']);
  expect(parseAllergen('milk')).toEqual(['dairy']);
  expect(parseAllergen('fish')).toBeUndefined();
  expect(parseDiet('Non-Veg')).toBe('nonveg');
});

it('asks again strictly above 2,000 or over budget', () => {
  expect(secondConfirmReasons(2000, null)).toEqual([]);
  expect(secondConfirmReasons(2001, null)).toEqual(['ABOVE_2000']);
  expect(secondConfirmReasons(2500, 400)).toEqual(['ABOVE_2000', 'OVER_BUDGET']);
  expect(secondConfirmReasons(400, 400)).toEqual([]);
});

it('ETA is prep time plus distance-based travel', () => {
  const a = { lat: 12.97, lng: 77.59 };
  const b = { lat: 13.06, lng: 77.59 }; // 10.0 km north: 13 km by road at 25 km/h
  expect(travelMinutes(a, a)).toBe(0);
  expect(travelMinutes(a, b)).toBe(32);
  expect(etaMinutes(15, a, b)).toBe(47);
});

it('walks the order lifecycle in sequence', () => {
  const t0 = new Date('2026-12-26T10:00:00Z');
  const at = (share: number) => statusAt(t0, null, new Date(t0.getTime() + share * SIM_SECONDS * 1000));
  expect([0, 0.2, 0.4, 0.7, 1].map(at)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  expect(statusAt(t0, new Date())).toBe('CANCELLED');
  expect(canCancel('ACCEPTED')).toBe(true);
  expect(canCancel('PREPARING')).toBe(false);
});
