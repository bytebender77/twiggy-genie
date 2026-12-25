import { describe, expect, it } from 'vitest';
import { understand } from '../lib/agent/understand';

describe('yes and no', () => {
  it.each(['yes', 'Yes!', 'yes please', 'yep, go ahead', 'haan', 'haan ji kar do', 'confirm', 'place the order', 'ok place it', 'go ahead', 'yes order it now'])(
    '"%s" is a yes', (t) => expect(understand(t).yes).toBe(true));
  it.each(['yes but make it two', 'yes no peanuts', 'ok', 'hmm', 'is that spicy?', 'yesterday', 'no', 'place it in another cart', 'order biryani', 'yes and add a dosa', 'not yes', 'dont place the order', ''])(
    '"%s" is not a yes', (t) => expect(understand(t).yes).toBe(false));
  it.each(['no', 'nahi', "don't", 'no thanks', 'not now', 'cancel'])('"%s" is a no', (t) => expect(understand(t).no).toBe(true));
  it('"no peanuts" is not a no', () => expect(understand('no peanuts').no).toBe(false));
});

describe('allergies', () => {
  it.each([
    ['no peanuts, I am vegetarian', ['peanut']],
    ['I am allergic to soy', ['soy']],
    ['allergic to peanuts, dairy and soy', ['peanut', 'dairy', 'soy']],
    ['jain food, gluten free', ['gluten']],
    ['something peanut and soy free', ['peanut', 'soy']],
    ['no tree nuts please', ['tree_nut']],
    ['mungfali mat dalna', ['peanut']],
    ['bina doodh ke kuch', ['dairy']],
    ["I can't have milk", ['dairy']],
    ['no nuts', ['peanut', 'tree_nut']],
    ['egg fried rice please', []],
    ['I want prawn curry', []],
    ['no problem, get me an egg biryani', []],
  ])('"%s"', (text, expected) => expect(understand(text).avoid).toEqual(expected));
  it('reports an allergy the data cannot cover', () => expect(understand('I am allergic to sesame').unknownAllergies).toEqual(['sesame']));
});

describe('limits', () => {
  it('separates money from minutes', () => {
    expect(understand('something spicy under ₹300 that arrives in 30 minutes')).toMatchObject({ maxTotal: 300, maxEta: 30, minSpice: 4 });
    expect(understand('biryani under 30 minutes')).toMatchObject({ maxTotal: undefined, maxEta: 30 });
    expect(understand('dinner under Rs. 1,500').maxTotal).toBe(1500);
    expect(understand('300 ke andar kuch teekha')).toMatchObject({ maxTotal: 300, minSpice: 4 });
    expect(understand('something less spicy')).toMatchObject({ minSpice: undefined, maxSpice: 2 });
  });
  it('reads diet and quantity', () => {
    expect(understand('I am vegetarian').diet).toBe('veg');
    expect(understand('non-vegetarian food').diet).toBeUndefined();
    expect(understand('veg hakka noodles').diet).toBeUndefined();
    expect(understand('get me a light jain lunch').diet).toBe('jain');
    expect(understand('chicken biryani for two').quantity).toBe(2);
    expect(understand('order 10 paneer biryanis for the office').quantity).toBe(10);
    expect(understand('make it three').quantity).toBe(3);
  });
});

it('knows when there is nothing to act on', () => {
  expect(understand('something nice')).toMatchObject({ hasTarget: false, wantsFood: true });
  expect(understand('make it two')).toMatchObject({ hasTarget: false, refersBack: true });
  expect(understand('track my order').aboutOrder).toBe(true);
  expect(understand('order from Spice House 7, whatever they recommend').hasTarget).toBe(true);
});
