/**
 * Reads the facts that safety depends on from the user's own words, in code:
 * is this a yes, which allergens and limits did they state, is there anything to act on.
 * The model never decides these. English and common Hinglish are covered.
 */
import { CUISINES, searchTerms } from '../core/catalogue';
import { parseAllergen, type Allergen, type Diet } from '../core/guardrails';

export interface Understanding {
  yes: boolean;
  no: boolean;
  avoid: Allergen[];
  /** Allergies we have no data for, such as "fish". The user must be told. */
  unknownAllergies: string[];
  diet?: Diet;
  wantsMeatOrEgg: boolean;
  maxTotal?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  quantity?: number;
  /** Refers to something said earlier: "make it two", "swap that". */
  refersBack: boolean;
  /** Names a dish, cuisine, restaurant or limit that is enough to search with. */
  hasTarget: boolean;
  wantsFood: boolean;
  /** The dish and cuisine words they used, ready to search with: "chicken biryani". */
  food: string;
  /** Asking, not ordering: "do you have dessert?". The cart must not change. */
  isQuestion: boolean;
  /** About an existing order: "track my order", "cancel it". */
  aboutOrder: boolean;
}

const YES_CORE = new Set('yes yeah yep yup yea haan han haa ji confirm confirmed proceed'.split(' '));
const YES_FILLER = new Set('please pls sure ok okay it the order now go ahead place do that this thanks thank you i kar karo do de dijiye bilkul sahi hai ha'.split(' '));
const YES_PHRASES = /^(ok |okay |sure |please )*(place (it|the order|order|my order)|go ahead|order (it|kar do|karo)|do it|sure|kar do)( please| now)*$/;
const NO_WORDS = new Set('no nope nah nahi nahin mat cancel stop dont wait not now thanks thank you please it that the order'.split(' '));

const NEGATORS = new Set(['no', 'without', 'avoid', 'minus', 'skip', 'bina', 'allergic', 'allergy', 'allergies', 'intolerant', 'exclude', 'cant', 'cannot', 'dont']);
const LINKING = new Set(['to', 'and', 'or', 'any', 'eat', 'have', 'aur', 'ya', 'is', 'are', 'with', 'contains', 'containing', 'add', 'put', 'want', 'i', 'the', 'also']);
const POSTFIX = new Set(['free', 'allergy', 'allergic', 'intolerant', 'nahi', 'nahin', 'mat', 'na']);
const MEAT_OR_EGG = /\b(chicken|mutton|prawns?|crab|fish|egg|eggs|anda|murgh|non[\s-]?veg|kathi|rogan josh|meat|seafood)\b/;

const NUMBERS: Record<string, number> = {
  a: 1, one: 1, ek: 1, two: 2, both: 2, couple: 2, three: 3, teen: 3, four: 4, chaar: 4, char: 4, five: 5, paanch: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10, dozen: 12,
};
/** Words that name food. Includes dishes we do not sell, so "pizza" gets an honest "no match". */
export const FOOD_WORDS = new Set(
  ('dosa idli vada upma fried rice biryani paneer chicken mutton prawn crab fish egg noodles manchurian paratha roti thali salad bowl khichdi chaat ' +
    'puri pav bhaji bhature chole dal jamun custard chikki rasmalai brownie roll curry masala dabeli bhel quinoa sprouts millet jeera kadai butter rogan josh ' +
    'dessert sweet sweets meetha mithai chinese healthy seafood indian street chettinad lemon usual pizza burger pasta sushi momos cake soup sandwich ' +
    'chawal murgh anda jhinga aloo gulab schezwan hakka').split(' '),
);

const foodIn = (text: string, avoid: Allergen[]) =>
  searchTerms(text)
    .filter((t) => FOOD_WORDS.has(t) || FOOD_WORDS.has(`${t}s`) || t === 'desserts')
    .filter((t) => !parseAllergen(t)?.some((a) => avoid.includes(a))) // "without egg" is not a search for egg
    .join(' ');

const wordsOf = (text: string) => text.toLowerCase().replace(/[’']/g, '').match(/[\p{L}\p{N}₹]+/gu) ?? [];

function readAllergens(words: string[]): Pick<Understanding, 'avoid' | 'unknownAllergies'> {
  const avoid = new Set<Allergen>();
  const unknown = new Set<string>();
  let negated = false;
  let allergy = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const pair = parseAllergen(`${word} ${words[i + 1] ?? ''}`); // "tree nuts"
    const found = pair ?? parseAllergen(word);
    if (NEGATORS.has(word)) {
      negated = true;
      allergy = word.startsWith('allerg') || word === 'intolerant';
    } else if (found) {
      // "peanut free", "soy and dairy free", "mungfali mat dalna"
      const rest = words.slice(i + (pair ? 2 : 1), i + 5);
      const after = rest.find((w) => !LINKING.has(w) && !parseAllergen(w));
      if (negated || (after && POSTFIX.has(after))) found.forEach((a) => avoid.add(a));
      if (pair) i++;
    } else if (!LINKING.has(word)) {
      if (negated && allergy) unknown.add(word);
      negated = false;
      allergy = false;
    }
  }
  return { avoid: [...avoid], unknownAllergies: [...unknown] };
}

export function understand(text: string): Understanding {
  const lower = text.toLowerCase().trim();
  const words = wordsOf(text);
  const joined = words.join(' ');

  const yes =
    words.length > 0 &&
    (YES_PHRASES.test(joined) || (words.some((w) => YES_CORE.has(w)) && words.every((w) => YES_CORE.has(w) || YES_FILLER.has(w))));
  const no = !yes && words.length > 0 && words.length <= 6 && words.every((w) => NO_WORDS.has(w)) && /\b(no|nope|nah|nahi|nahin|mat|cancel|stop|dont|wait|not)\b/.test(joined);

  const minutes = /(?:in|within|under|below|less than)\s*(\d{1,3})\s*(?:min|minute)/.exec(lower);
  const halfHour = /half (?:an )?hour|aadhe ghante/.test(lower);
  // A number followed by a time or distance unit is not a price.
  const notTime = String.raw`(?!\d|,\d|\s*(?:min|minute|hour|hr|km|%))`;
  const money =
    new RegExp(String.raw`(?:under|below|within|less than|max(?:imum)?|up ?to|budget(?: is| of)?|not more than)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)${notTime}`).exec(lower) ??
    /(?:₹|rs\.?\s*)?(\d[\d,]*)\s*(?:₹|rs|rupees|rupaye|bucks)?\s*(?:se kam|ke andar|ke under|tak\b|max\b|budget)/.exec(lower);

  const mild = /\b(less spicy|not (too |very )?spicy|mild|kam (teekha|tikha|spicy)|no spice|light|halka)\b/.test(joined);
  const spicy = !mild && /\b(spicy|spiciest|teekha|tikha|teekhi|hot)\b/.test(joined);

  const jain = /\bjain\b|\b(no|without|bina) (onion|pyaaz|pyaz)\b/.test(joined);
  const veg = /\b(vegetarian|shakahari|pure veg|veg (food|dinner|lunch|meal|only|option|options))\b/.test(joined) || /\b(i am|im|main) veg\b/.test(joined);
  const nonveg = /\bnon ?veg/.test(joined);
  const wantsMeatOrEgg = MEAT_OR_EGG.test(lower.replace(/\b(no|without|bina)\s+(eggs?|meat|chicken|fish)\b/g, ''));

  const { avoid, unknownAllergies } = readAllergens(words);

  const qty =
    /\b(?:make (?:it|that|them)|for|order|get|get me|want|add|need|chahiye)\s+(\d{1,2}|[a-z]+)\b(?!\s*(?:min|rs|rupees|hour))/.exec(joined)?.[1] ??
    /\b(\d{1,2}|ek|teen|chaar|paanch|do)\s+(?:plate|plates|pieces|biryani|biryanis)\b/.exec(joined)?.[1];
  const quantity = qty === undefined ? undefined : qty === 'do' ? 2 : /^\d+$/.test(qty) ? Number(qty) : NUMBERS[qty];

  const cuisine = CUISINES.some((c) => lower.includes(c.toLowerCase()));
  const namesFood = cuisine || words.some((w) => FOOD_WORDS.has(w) || FOOD_WORDS.has(w.replace(/s$/, '')));
  const namesRestaurant = /\b(?:from|at)\s+(?!home|work|office)[a-z]/.test(joined);
  const maxTotal = money ? Number(money[1]!.replace(/,/g, '')) : undefined;
  const maxEta = minutes ? Number(minutes[1]) : halfHour ? 30 : undefined;

  return {
    yes, no, avoid, unknownAllergies,
    diet: nonveg ? undefined : jain ? 'jain' : veg ? 'veg' : undefined,
    wantsMeatOrEgg,
    maxTotal: maxTotal && maxTotal > 0 ? maxTotal : undefined,
    maxEta,
    minSpice: spicy ? 4 : undefined,
    maxSpice: mild ? 2 : undefined,
    quantity: quantity && quantity > 0 ? quantity : undefined,
    refersBack: /\b(make (it|that|them)|swap|replace|change|instead|another|same|remove|one more|double|that one|this one|usko|isko)\b/.test(joined),
    hasTarget: namesFood || namesRestaurant || jain || veg || spicy || mild || avoid.length > 0 || maxTotal !== undefined || maxEta !== undefined,
    food: foodIn(text, avoid),
    isQuestion: /^(do|does|is|are|what|whats|which|how|why|when|kya|show|list|tell|suggest|compare)\b/.test(joined),
    aboutOrder: /\b(track|cancel|status|history|where is|wheres|kahan|my (last )?order|refund)\b/.test(joined),
    wantsFood: /\b(something|anything|food|hungry|bhook|khana|eat|order|dinner|lunch|breakfast|snack|meal|surprise|recommend|suggest|kuch)\b/.test(joined),
  };
}
