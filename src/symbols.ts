/**
 * Chart symbols as one SVG sprite sheet per theme, drawn from the theme's
 * palette. The renderer rasterises the sheet, so the colours live only in
 * style.ts and night red stays red in the symbols too.
 *
 * The shapes follow the IALA buoyage system and the paper chart: the hull
 * shape from BOYSHP, the colour bands from COLOUR read top down, a topmark
 * for cardinal, isolated danger, safe water and special marks, a light
 * flare in the light's colour, and the rock and wreck signs.
 */

import { createHash } from "node:crypto";
import type { Palette } from "./style.js";

export const CELL = 32;
const COLUMNS = 16;

export interface SpriteImage {
  x: number;
  y: number;
  width: number;
  height: number;
  pixelRatio: number;
}

export interface Sprite {
  /** Content hash, so the renderer rasterises each sheet once. */
  id: string;
  svg: string;
  index: Record<string, SpriteImage>;
}

/** Hull shapes, keyed by the name used in icon names. */
export const SHAPES = ["cone", "can", "sphere", "pillar", "spar", "stake"];

/** BOYSHP code → hull shape; others draw as a pillar. */
export const BOYSHP: Record<number, string> = {
  1: "cone",
  2: "can",
  3: "sphere",
  4: "pillar",
  5: "spar",
  6: "can",
  7: "can",
  8: "can",
};

/**
 * The colour lists a sheet carries a band pattern for: every single colour
 * and the patterns of IALA marks. Any other list is drawn in its first
 * colour (style.ts falls back to that icon).
 */
export const PATTERNS = [
  "1",
  "2",
  "3",
  "4",
  "6",
  "2,6",
  "6,2",
  "2,6,2",
  "6,2,6",
  "2,3,2",
  "3,1",
  "1,3",
  "3,1,3",
  "1,3,1",
  "3,4,3",
  "4,3,4",
  // Colours the sheet has no band for (orange, blue, grey, ...): magenta,
  // which no buoyage scheme uses, rather than a misleading black.
  "other",
];

export const TOPMARKS = ["n", "e", "s", "w", "isd", "saw", "spp"];
export const LIGHT_COLOURS = ["1", "3", "4", "6", "other"];

function colourOf(p: Palette, code: string): string {
  switch (code) {
    case "1":
      return p.white;
    case "3":
      return p.red;
    case "4":
      return p.green;
    case "6":
      return p.yellow;
    case "2":
      return p.markBlack;
    default:
      return p.magenta;
  }
}

/** Outline of a hull in a 32 px cell, its foot at (16, 30). */
function hullPath(shape: string): string {
  switch (shape) {
    case "cone":
      return "M16 6 L24 29 L8 29 Z";
    case "can":
      return "M9 11 L23 11 L23 29 L9 29 Z";
    case "sphere":
      return "M16 12 A8.5 8.5 0 1 1 15.99 12 Z";
    case "spar":
      return "M14 5 L18 5 L18 29 L14 29 Z";
    case "stake":
      return "M14.5 6 L17.5 6 L17.5 29 L14.5 29 Z";
    default:
      return "M13 5 L19 5 L23 29 L9 29 Z";
  }
}

/** Height of each hull above its charted position, in px. */
export const HULL_HEIGHT: Record<string, number> = {
  cone: 24,
  can: 19,
  sphere: 18,
  pillar: 25,
  spar: 25,
  stake: 24,
};

function hullTop(shape: string): number {
  return 30 - (HULL_HEIGHT[shape] ?? 25);
}

function hull(p: Palette, shape: string, pattern: string, id: string): string {
  const codes = pattern.split(",");
  const top = hullTop(shape);
  const band = (29 - top) / codes.length;
  const path = hullPath(shape);
  const stripes = codes
    .map(
      (c, i) =>
        `<rect x="0" y="${(top + i * band).toFixed(2)}" width="32" ` +
        `height="${(band + 0.5).toFixed(2)}" fill="${colourOf(p, c)}"/>`,
    )
    .join("");
  return (
    `<clipPath id="${id}"><path d="${path}"/></clipPath>` +
    `<g clip-path="url(#${id})">${stripes}</g>` +
    `<path d="${path}" fill="none" stroke="${p.black}" stroke-width="1.2"/>` +
    // The charted position: a small ring at the foot.
    `<circle cx="16" cy="30" r="1.6" fill="${p.halo}" stroke="${p.black}" stroke-width="1"/>`
  );
}

/** A topmark drawn at the cell's foot; the style lifts it above the hull. */
function topmark(p: Palette, kind: string): string {
  const k = p.markBlack;
  const up = (y: number): string => `M16 ${y} L21 ${y + 8} L11 ${y + 8} Z`;
  const down = (y: number): string => `M11 ${y} L21 ${y} L16 ${y + 8} Z`;
  const fill = (d: string, c: string): string =>
    `<path d="${d}" fill="${c}" stroke="${p.black}" stroke-width="0.8"/>`;
  const ball = (cy: number, c: string): string =>
    `<circle cx="16" cy="${cy}" r="3.6" fill="${c}" stroke="${p.black}" stroke-width="0.8"/>`;
  const mast = `<path d="M16 24 L16 32" stroke="${p.black}" stroke-width="1.2"/>`;
  switch (kind) {
    case "n":
      return mast + fill(up(6), k) + fill(up(15), k);
    case "s":
      return mast + fill(down(6), k) + fill(down(15), k);
    case "e":
      return mast + fill(up(5), k) + fill(down(15), k);
    case "w":
      return mast + fill(down(6), k) + fill(up(14), k);
    case "isd":
      return mast + ball(11, k) + ball(20, k);
    case "saw":
      return mast + ball(19, p.red);
    default:
      return (
        mast +
        `<path d="M12 13 L20 21 M20 13 L12 21" stroke="${p.yellow}" stroke-width="2.6"/>` +
        `<path d="M12 13 L20 21 M20 13 L12 21" stroke="${p.black}" stroke-width="0.8"/>`
      );
  }
}

/** A light flare from the position (cell centre) towards south-east. */
function flare(p: Palette, code: string): string {
  const c =
    code === "1" || code === "6"
      ? p.yellow
      : code === "3"
        ? p.red
        : code === "4"
          ? p.green
          : p.magenta;
  return (
    `<path d="M16 16 C19 15 27 23 28 27 C27 29 24 29 23 28 C19 24 15 19 16 16 Z" ` +
    `fill="${c}" stroke="${p.black}" stroke-width="0.8"/>`
  );
}

function danger(p: Palette, kind: string): string {
  const k = p.danger;
  if (kind === "rock") {
    return (
      `<path d="M16 9 L16 23 M9 16 L23 16" stroke="${k}" stroke-width="1.6"/>` +
      [
        [11, 11],
        [21, 11],
        [11, 21],
        [21, 21],
      ]
        .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.2" fill="${k}"/>`)
        .join("")
    );
  }
  // Wreck: hull line with three masts.
  return (
    `<path d="M5 16 L27 16 M10 11 L10 21 M16 9 L16 23 M22 11 L22 21" ` +
    `stroke="${k}" stroke-width="1.6"/>`
  );
}

/** Icon name prefixes; style.ts builds names from data with them. */
export const PREFIX = { hull: "b-", topmark: "t-" };

/** Icon names, used by style.ts. */
export const icon = {
  hull: (shape: string, pattern: string): string =>
    `${PREFIX.hull}${shape}-${pattern.replace(/,/g, "_")}`,
  topmark: (kind: string): string => `${PREFIX.topmark}${kind}`,
  light: (code: string): string => `l-${code}`,
  danger: (kind: string): string => `d-${kind}`,
};

export function buildSprite(p: Palette): Sprite {
  const cells: [string, string][] = [];
  let n = 0;
  for (const shape of SHAPES) {
    for (const pattern of PATTERNS) {
      cells.push([
        icon.hull(shape, pattern),
        hull(p, shape, pattern, `c${n++}`),
      ]);
    }
  }
  for (const t of TOPMARKS) cells.push([icon.topmark(t), topmark(p, t)]);
  for (const c of LIGHT_COLOURS) cells.push([icon.light(c), flare(p, c)]);
  for (const d of ["rock", "wreck"]) cells.push([icon.danger(d), danger(p, d)]);

  const index: Record<string, SpriteImage> = {};
  const parts: string[] = [];
  cells.forEach(([name, body], i) => {
    const x = (i % COLUMNS) * CELL;
    const y = Math.floor(i / COLUMNS) * CELL;
    index[name] = { x, y, width: CELL, height: CELL, pixelRatio: 1 };
    parts.push(`<g transform="translate(${x} ${y})">${body}</g>`);
  });
  const width = COLUMNS * CELL;
  const height = Math.ceil(cells.length / COLUMNS) * CELL;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" ` +
    `height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  const id = createHash("sha256")
    .update(svg)
    .update(JSON.stringify(index))
    .digest("hex")
    .slice(0, 16);
  return { id, svg, index };
}
