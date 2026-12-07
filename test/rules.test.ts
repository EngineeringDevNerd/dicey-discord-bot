import { describe, expect, it } from "vitest";
import { allowedCategories, basePoints, earnsDiceyBonus, emptyCard, pointsFor, rollDice, totals } from "../src/rules";

describe("scoring", () => {
  it("scores the upper boxes", () => {
    expect(basePoints("threes", [3, 3, 1, 3, 6])).toBe(9);
    expect(basePoints("sixes", [1, 2, 3, 4, 5])).toBe(0);
  });
  it("scores kinds, full house and chance", () => {
    expect(basePoints("three", [4, 4, 4, 1, 2])).toBe(15);
    expect(basePoints("three", [4, 4, 3, 1, 2])).toBe(0);
    expect(basePoints("four", [2, 2, 2, 2, 6])).toBe(14);
    expect(basePoints("four", [2, 2, 2, 6, 6])).toBe(0);
    expect(basePoints("house", [2, 2, 6, 6, 6])).toBe(25);
    expect(basePoints("house", [6, 6, 6, 6, 6])).toBe(0);
    expect(basePoints("chance", [1, 2, 3, 4, 6])).toBe(16);
  });
  it("scores straights", () => {
    expect(basePoints("small", [1, 2, 3, 4, 6])).toBe(30);
    expect(basePoints("small", [3, 4, 5, 6, 6])).toBe(30);
    expect(basePoints("small", [1, 2, 3, 5, 6])).toBe(0);
    expect(basePoints("large", [2, 3, 4, 5, 6])).toBe(40);
    expect(basePoints("large", [1, 2, 3, 4, 6])).toBe(0);
    expect(basePoints("small", [5, 4, 3, 2, 1])).toBe(30);
  });
  it("scores five of a kind", () => {
    expect(basePoints("dicey", [5, 5, 5, 5, 5])).toBe(50);
    expect(basePoints("dicey", [5, 5, 5, 5, 4])).toBe(0);
  });
});

describe("joker rule", () => {
  it("lets you put a first five of a kind anywhere", () => {
    expect(allowedCategories(emptyCard(), [4, 4, 4, 4, 4])).toHaveLength(13);
  });
  it("forces the matching upper box once Dicey is filled", () => {
    const card = { ...emptyCard(), dicey: 50 };
    expect(allowedCategories(card, [4, 4, 4, 4, 4])).toEqual(["fours"]);
    expect(earnsDiceyBonus(card, [4, 4, 4, 4, 4])).toBe(true);
  });
  it("gives full points in a lower box when the upper box is taken", () => {
    const card = { ...emptyCard(), dicey: 50, fours: 12 };
    const allowed = allowedCategories(card, [4, 4, 4, 4, 4]);
    expect(allowed).not.toContain("ones");
    expect(allowed).toContain("large");
    expect(pointsFor(card, "large", [4, 4, 4, 4, 4])).toBe(40);
    expect(pointsFor(card, "small", [4, 4, 4, 4, 4])).toBe(30);
    expect(pointsFor(card, "house", [4, 4, 4, 4, 4])).toBe(25);
  });
  it("makes you take a zero up top when the lower boxes are all full", () => {
    const card = { ...emptyCard(), dicey: 0, fours: 12, three: 10, four: 10, house: 25, small: 30, large: 40, chance: 20 };
    expect(allowedCategories(card, [4, 4, 4, 4, 4])).toEqual(["ones", "twos", "threes", "fives", "sixes"]);
    expect(earnsDiceyBonus(card, [4, 4, 4, 4, 4])).toBe(false); // Dicey was scratched
  });
});

describe("totals", () => {
  it("adds the upper bonus at 63", () => {
    const card = { ...emptyCard(), ones: 3, twos: 6, threes: 9, fours: 12, fives: 15, sixes: 18 };
    expect(totals(card, 0)).toMatchObject({ upper: 63, upperBonus: 35, total: 98 });
    expect(totals({ ...card, sixes: 12 }, 0).upperBonus).toBe(0);
  });
  it("adds 100 per Dicey bonus", () => {
    expect(totals({ ...emptyCard(), dicey: 50 }, 2).total).toBe(250);
  });
});

describe("rolling", () => {
  it("keeps held dice", () => {
    const out = rollDice([6, 6, 1, 2, 3], [true, true, false, false, false], () => 0.99);
    expect(out).toEqual([6, 6, 6, 6, 6]);
  });
  it("always rolls 1 to 6", () => {
    expect(rollDice([0, 0, 0, 0, 0], [false, false, false, false, false], () => 0)).toEqual([1, 1, 1, 1, 1]);
    expect(rollDice([0, 0, 0, 0, 0], [false, false, false, false, false], () => 0.999999)).toEqual([6, 6, 6, 6, 6]);
  });
});
