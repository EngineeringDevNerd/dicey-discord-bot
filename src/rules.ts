// The rules of Dicey: five dice, up to three rolls a turn, thirteen boxes.
// Pure functions only, shared by the bot and the board app.

export const CATEGORIES = [
  { key: "ones", name: "Ones", short: "1s", upper: 1 },
  { key: "twos", name: "Twos", short: "2s", upper: 2 },
  { key: "threes", name: "Threes", short: "3s", upper: 3 },
  { key: "fours", name: "Fours", short: "4s", upper: 4 },
  { key: "fives", name: "Fives", short: "5s", upper: 5 },
  { key: "sixes", name: "Sixes", short: "6s", upper: 6 },
  { key: "three", name: "Three of a Kind", short: "3 Kind", upper: 0 },
  { key: "four", name: "Four of a Kind", short: "4 Kind", upper: 0 },
  { key: "house", name: "Full House", short: "Full House", upper: 0 },
  { key: "small", name: "Small Straight", short: "Sm Straight", upper: 0 },
  { key: "large", name: "Large Straight", short: "Lg Straight", upper: 0 },
  { key: "dicey", name: "Dicey", short: "Dicey", upper: 0 },
  { key: "chance", name: "Chance", short: "Chance", upper: 0 },
] as const;

export type CategoryKey = (typeof CATEGORIES)[number]["key"];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key) as CategoryKey[];
export const TURNS = CATEGORIES.length;
export const ROLLS_PER_TURN = 3;

export const UPPER_BONUS_AT = 63;
export const UPPER_BONUS = 35;
export const FULL_HOUSE = 25;
export const SMALL_STRAIGHT = 30;
export const LARGE_STRAIGHT = 40;
export const DICEY = 50;
export const DICEY_BONUS = 100;

/** A scorecard: points per box, or null while the box is still open. */
export type Card = Record<CategoryKey, number | null>;

export const emptyCard = (): Card => Object.fromEntries(CATEGORY_KEYS.map((k) => [k, null])) as Card;
export const categoryIndex = (k: CategoryKey) => CATEGORY_KEYS.indexOf(k);
export const isCategory = (k: string): k is CategoryKey => (CATEGORY_KEYS as string[]).includes(k);
export const categoryName = (k: CategoryKey) => CATEGORIES[categoryIndex(k)].name;

const counts = (dice: number[]) => {
  const c = [0, 0, 0, 0, 0, 0, 0];
  for (const d of dice) c[d]++;
  return c;
};
const sum = (dice: number[]) => dice.reduce((a, b) => a + b, 0);
const hasRun = (dice: number[], len: number) => {
  const set = new Set(dice);
  for (let start = 1; start + len - 1 <= 6; start++) {
    let ok = true;
    for (let v = start; v < start + len; v++) if (!set.has(v)) ok = false;
    if (ok) return true;
  }
  return false;
};

export const isDicey = (dice: number[]) => dice.length === 5 && dice[0] > 0 && dice.every((d) => d === dice[0]);

/** Points the dice are worth in a box by the plain rules (no joker). */
export function basePoints(k: CategoryKey, dice: number[]): number {
  const c = counts(dice);
  const most = Math.max(...c);
  switch (k) {
    case "ones": case "twos": case "threes": case "fours": case "fives": case "sixes": {
      const face = CATEGORIES[categoryIndex(k)].upper;
      return c[face] * face;
    }
    case "three": return most >= 3 ? sum(dice) : 0;
    case "four": return most >= 4 ? sum(dice) : 0;
    case "house": return c.includes(3) && c.includes(2) ? FULL_HOUSE : 0;
    case "small": return hasRun(dice, 4) ? SMALL_STRAIGHT : 0;
    case "large": return hasRun(dice, 5) ? LARGE_STRAIGHT : 0;
    case "dicey": return most === 5 ? DICEY : 0;
    case "chance": return sum(dice);
  }
}

const upperKeyFor = (face: number) => CATEGORY_KEYS[face - 1];

/**
 * Joker rule: you rolled five of a kind but the Dicey box is already filled.
 * Then you must use the matching upper box if it's open. If it isn't, any
 * lower box scores full points (Full House 25, straights 30/40). If every
 * lower box is full too, you have to take a zero in an open upper box.
 */
export function jokerActive(card: Card, dice: number[]): boolean {
  return isDicey(dice) && card.dicey !== null;
}

/** Boxes you're allowed to fill with these dice. */
export function allowedCategories(card: Card, dice: number[]): CategoryKey[] {
  const open = CATEGORY_KEYS.filter((k) => card[k] === null);
  if (!jokerActive(card, dice)) return open;
  const upper = upperKeyFor(dice[0]);
  if (card[upper] === null) return [upper];
  const lowerOpen = open.filter((k) => CATEGORIES[categoryIndex(k)].upper === 0);
  return lowerOpen.length ? lowerOpen : open;
}

/** Points you'd get for putting these dice in this box (with the joker rule). */
export function pointsFor(card: Card, k: CategoryKey, dice: number[]): number {
  if (jokerActive(card, dice) && CATEGORIES[categoryIndex(k)].upper === 0) {
    if (k === "house") return FULL_HOUSE;
    if (k === "small") return SMALL_STRAIGHT;
    if (k === "large") return LARGE_STRAIGHT;
  }
  return basePoints(k, dice);
}

/** True if scoring these dice also earns a +100 Dicey bonus. */
export const earnsDiceyBonus = (card: Card, dice: number[]) => isDicey(dice) && card.dicey === DICEY;

export interface Totals {
  upper: number;
  upperBonus: number;
  lower: number;
  diceyBonus: number;
  total: number;
}

export function totals(card: Card, diceyBonuses: number): Totals {
  let upper = 0;
  let lower = 0;
  for (const c of CATEGORIES) {
    const v = card[c.key] ?? 0;
    if (c.upper) upper += v;
    else lower += v;
  }
  const upperBonus = upper >= UPPER_BONUS_AT ? UPPER_BONUS : 0;
  const diceyBonus = diceyBonuses * DICEY_BONUS;
  return { upper, upperBonus, lower, diceyBonus, total: upper + upperBonus + lower + diceyBonus };
}

export const boxesFilled = (card: Card) => CATEGORY_KEYS.filter((k) => card[k] !== null).length;
export const cardDone = (card: Card) => boxesFilled(card) === TURNS;

/** Roll the dice that aren't held. `rand` returns 0 <= x < 1. */
export function rollDice(dice: number[], held: boolean[], rand: () => number): number[] {
  return dice.map((d, i) => (held[i] && d > 0 ? d : 1 + Math.floor(rand() * 6)));
}

/** A fair random number from the system's secure generator. */
export function secureRandom(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] / 2 ** 32;
}

export const DIE_FACES = ["", "⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
