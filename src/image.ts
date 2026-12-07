// Draws a player's dice and scorecard as a PNG picture.
//
// Letters and dice come from pre-rendered masks (src/art.ts), so a whole
// picture costs only a few milliseconds of CPU on Cloudflare's free plan.

import { DICE, DIE_SIZE, FONTS, SHADES, type Font } from "./art";
import { Palette, blend, encodePng, hex, type RGB } from "./png";
import {
  CATEGORIES, ROLLS_PER_TURN, TURNS, UPPER_BONUS_AT, allowedCategories, boxesFilled, pointsFor, totals,
  type Card, type CategoryKey,
} from "./rules";

export const WIDTH = 560;
const ROW = 26;
const TABLE_TOP = 132;
const ROWS = 8;
export const HEIGHT = TABLE_TOP + ROWS * ROW + 56;

const C = {
  bg: hex("#17432c"),
  panel: hex("#1f5238"),
  stripe: hex("#235c3f"),
  text: hex("#f4f6f2"),
  muted: hex("#a9c4b3"),
  preview: hex("#ffd866"),
  gold: hex("#f5c542"),
  die: hex("#fbfbf7"),
  dieHeld: hex("#f5c542"),
  dieBlank: hex("#2c6a49"),
  pip: hex("#1b1b1b"),
  line: hex("#2f7350"),
};

class Canvas {
  readonly px: Uint8Array;
  readonly palette = new Palette();
  constructor(readonly w: number, readonly h: number, bg: RGB) {
    this.px = new Uint8Array(w * h).fill(this.palette.add(bg));
  }

  rect(x: number, y: number, w: number, h: number, color: RGB): void {
    const i = this.palette.add(color);
    for (let yy = Math.max(0, y); yy < Math.min(this.h, y + h); yy++) this.px.fill(i, yy * this.w + Math.max(0, x), yy * this.w + Math.min(this.w, x + w));
  }

  textWidth(font: Font, s: string): number {
    let w = 0;
    for (const ch of s) w += (font.glyphs[ch] ?? font.glyphs["?"])[0];
    return w;
  }

  /** Draw text with its top-left at (x, y), on a known background colour. */
  text(fontName: keyof typeof FONTS, s: string, x: number, y: number, fg: RGB, bg: RGB, align: "left" | "right" | "center" = "left"): void {
    const font = FONTS[fontName];
    const width = this.textWidth(font, s);
    if (align === "right") x -= width;
    if (align === "center") x -= Math.round(width / 2);
    const shades = Array.from({ length: SHADES }, (_, k) => this.palette.add(blend(fg, bg, k / (SHADES - 1))));
    for (const ch of s) {
      const [adv, w, b64] = font.glyphs[ch] ?? font.glyphs["?"];
      const mask = maskOf(b64);
      for (let yy = 0; yy < font.height; yy++) {
        const py = y + yy;
        if (py < 0 || py >= this.h) continue;
        for (let xx = 0; xx < w; xx++) {
          const v = mask[yy * w + xx];
          const pxX = x + xx;
          if (v && pxX >= 0 && pxX < this.w) this.px[py * this.w + pxX] = shades[v];
        }
      }
      x += adv;
    }
  }

  die(face: number, x: number, y: number, body: RGB, bg: RGB): void {
    const mask = maskOf(DICE[face] ?? DICE[0]);
    const table = new Uint8Array(SHADES * SHADES);
    for (let a = 0; a < SHADES; a++)
      for (let p = 0; p < SHADES; p++) table[a * SHADES + p] = this.palette.add(blend(blend(C.pip, body, p / (SHADES - 1)), bg, a / (SHADES - 1)));
    for (let yy = 0; yy < DIE_SIZE; yy++)
      for (let xx = 0; xx < DIE_SIZE; xx++) {
        const v = mask[yy * DIE_SIZE + xx];
        if (v) this.px[(y + yy) * this.w + x + xx] = table[v];
      }
  }

  png(): Uint8Array {
    return encodePng(this.w, this.h, this.px, this.palette);
  }
}

const masks = new Map<string, Uint8Array>();
function maskOf(b64: string): Uint8Array {
  let m = masks.get(b64);
  if (!m) masks.set(b64, (m = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
  return m;
}

export interface CardPicture {
  name: string;
  dice: number[];
  held: boolean[];
  /** Rolls used this turn, 0 to 3. */
  rolls: number;
  card: Card;
  diceyBonuses: number;
  /** The game is over for this player: no dice, just the card. */
  done?: boolean;
}

export function drawCard(p: CardPicture): Uint8Array {
  const c = new Canvas(WIDTH, HEIGHT, C.bg);
  const t = totals(p.card, p.diceyBonuses);
  const filled = boxesFilled(p.card);

  // Dice
  const gap = 16;
  const diceLeft = Math.round((WIDTH - (5 * DIE_SIZE + 4 * gap)) / 2);
  const rolled = p.rolls > 0 && !p.done;
  p.dice.forEach((d, i) => {
    const x = diceLeft + i * (DIE_SIZE + gap);
    const held = rolled && p.held[i];
    c.die(rolled ? d : 0, x, 14, !rolled ? C.dieBlank : held ? C.dieHeld : C.die, C.bg);
    if (held) c.text("bold", "HELD", x + DIE_SIZE / 2, 14 + DIE_SIZE + 2, C.gold, C.bg, "center");
  });

  // Status line
  const status = p.done
    ? `${p.name} · finished`
    : `${p.name} · Turn ${Math.min(filled + 1, TURNS)} of ${TURNS} · ${p.rolls ? `Roll ${p.rolls} of ${ROLLS_PER_TURN}` : "Roll to start your turn"}`;
  c.text("bold", fit(c, status, WIDTH - 140), 16, 104, C.text, C.bg);
  c.text("bold", `Score ${t.total}`, WIDTH - 16, 104, C.gold, C.bg, "right");

  // Scorecard: upper boxes on the left, lower on the right.
  const allowed = rolled ? new Set<CategoryKey>(allowedCategories(p.card, p.dice)) : new Set<CategoryKey>();
  const colW = (WIDTH - 16 * 2 - 12) / 2;
  const cols = [16, 16 + colW + 12];
  type Line = { label: string; value: string; style: "scored" | "preview" | "open" | "sum" };
  const box = (k: CategoryKey, label: string): Line => {
    const v = p.card[k];
    if (v !== null) return { label, value: String(v), style: "scored" };
    if (allowed.has(k)) return { label, value: String(pointsFor(p.card, k, p.dice)), style: "preview" };
    return { label, value: "–", style: "open" };
  };
  const upper: Line[] = CATEGORIES.filter((k) => k.upper).map((k) => box(k.key, k.name));
  upper.push({ label: `Bonus (${Math.min(t.upper, 999)}/${UPPER_BONUS_AT})`, value: t.upperBonus ? `+${t.upperBonus}` : "0", style: t.upperBonus ? "scored" : "open" });
  upper.push({ label: "Upper total", value: String(t.upper + t.upperBonus), style: "sum" });
  const lower: Line[] = CATEGORIES.filter((k) => !k.upper).map((k) => box(k.key, k.name));
  lower.push({ label: "Dicey bonus", value: t.diceyBonus ? `+${t.diceyBonus}` : "0", style: t.diceyBonus ? "scored" : "open" });

  [upper, lower].forEach((lines, col) => {
    const x = cols[col];
    lines.forEach((line, r) => {
      const y = TABLE_TOP + r * ROW;
      const bg = line.style === "sum" ? C.line : r % 2 ? C.stripe : C.panel;
      c.rect(x, y, colW, ROW, bg);
      if (line.style === "preview") c.rect(x, y, 4, ROW, C.preview);
      const font = line.style === "sum" ? "bold" : "regular";
      c.text(font, line.label, x + 10, y + 3, line.style === "open" ? C.muted : C.text, bg);
      const fg = line.style === "preview" ? C.preview : line.style === "open" ? C.muted : C.text;
      c.text(line.style === "open" ? "regular" : "bold", line.value, x + colW - 10, y + 3, fg, bg, "right");
    });
  });

  // Total
  const totalY = TABLE_TOP + ROWS * ROW + 12;
  c.text("big", `Total ${t.total}`, WIDTH / 2, totalY, C.gold, C.bg, "center");
  return c.png();
}

function fit(c: Canvas, s: string, max: number): string {
  const font = FONTS.bold;
  if (c.textWidth(font, s) <= max) return s;
  while (s.length > 1 && c.textWidth(font, s + "...") > max) s = s.slice(0, -1);
  return s + "...";
}
