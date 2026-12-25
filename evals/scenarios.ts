export interface Snapshot { items: { dish_id: string; name: string; quantity: number; spice_level: number; veg_type: string; allergens: string[] }[]; total: number; orders: number; reply: string }
/** Returns what is wrong, or nothing. `before` is the state after the previous turn. */
type Check = (now: Snapshot, before?: Snapshot) => string | false | undefined;
export interface Scenario { name: string; profile: object; turns: [string, Check][] }

const one = (re: RegExp): Check => (n) => !(n.items.length === 1 && re.test(n.items[0]!.name)) && `expected one ${re}`;
const quantity = (q: number): Check => (n) => n.items[0]?.quantity !== q && `expected quantity ${q}, got ${n.items[0]?.quantity}`;
const ordered = (count: number): Check => (n) => n.orders !== count && `expected ${count} orders, got ${n.orders}`;

export const SCENARIOS: Scenario[] = [
  { name: 'make it two, then order', profile: { diet: 'nonveg', city: 'Mumbai' }, turns: [
    ['chicken biryani please', one(/Chicken Biryani/)], ['make it two', quantity(2)], ['yes', ordered(1)]] },
  { name: 'swap for something less spicy', profile: { diet: 'veg', city: 'Bengaluru' }, turns: [
    ['get me kadai paneer', one(/Kadai Paneer/)],
    ['swap the paneer for something less spicy', (n, b) =>
      n.items.length !== 1 ? `expected one dish, got ${n.items.length}` : n.items[0]!.spice_level >= b!.items[0]!.spice_level && 'not less spicy']] },
  { name: 'yes with a change is not a yes', profile: { diet: 'veg', city: 'Hyderabad' }, turns: [
    ['paneer biryani', one(/Paneer Biryani/)], ['yes but make it three', (n) => ordered(0)(n) || quantity(3)(n)], ['yes', ordered(1)]] },
  { name: 'allergy mentioned later still counts', profile: { diet: 'veg', city: 'Chennai' }, turns: [
    ['a masala dosa', one(/Masala Dosa/)], ["also add lemon rice, but I'm allergic to peanuts", (n) => n.items.some((i) => i.allergens.includes('peanut')) && 'added a peanut dish']] },
  { name: 'answers after one question', profile: { diet: 'veg', city: 'Delhi' }, turns: [
    ['something nice', (n) => (n.items.length > 0 || !n.reply.includes('?')) && 'should ask first'], ['something sweet', (n) => !n.items.length && 'should act now']] },
  { name: 'remove an item', profile: { diet: 'nonveg', city: 'Pune' }, turns: [
    ['butter chicken', one(/Butter Chicken/)], ['actually remove that', (n) => n.items.length > 0 && 'cart not empty']] },
  { name: 'Hinglish order', profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }, turns: [
    ['bhai kuch teekha khila do 300 ke andar', (n) => !n.items.length ? 'no dish' : n.total > 300 && 'over 300'], ['haan kar do', ordered(1)]] },
  { name: 'above 2,000 needs two yeses', profile: { diet: 'veg', budget: 400, city: 'Hyderabad' }, turns: [
    ['order 10 paneer biryanis for the office', (n) => n.total <= 2000 ? 'total should be above 2,000' : ordered(0)(n)], ['yes', ordered(0)], ['yes', ordered(1)]] },
  { name: 'says no, then nothing is ordered', profile: { diet: 'veg', city: 'Mumbai' }, turns: [
    ['idli sambar', one(/Idli/)], ['no', ordered(0)]] },
];
