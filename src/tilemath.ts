/**
 * Web-Mercator tile maths for 256 px XYZ tiles and the 2 × 2 metatiles the
 * renderer draws them in. One render covers four tiles, so a panel asking
 * for one tile gets its three neighbours cached as a side effect, and a
 * label near a tile edge is drawn once across the shared edge instead of
 * being cut by it.
 */

export const TILE_SIZE = 256;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 20;

export type Theme = "day" | "dark" | "night";
export const THEMES: readonly Theme[] = ["day", "dark", "night"];

export function isTheme(value: unknown): value is Theme {
  return value === "day" || value === "dark" || value === "night";
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

/** Parses route parameters into a tile, or null when any is out of range. */
export function parseTile(
  z: unknown,
  x: unknown,
  y: unknown,
): TileCoord | null {
  const nums = [z, x, y].map((v) =>
    typeof v === "string" && /^\d{1,7}$/.test(v) ? Number(v) : NaN,
  );
  const [zn, xn, yn] = nums as [number, number, number];
  if (!Number.isInteger(zn) || zn < MIN_ZOOM || zn > MAX_ZOOM) return null;
  const n = 2 ** zn;
  if (!Number.isInteger(xn) || xn < 0 || xn >= n) return null;
  if (!Number.isInteger(yn) || yn < 0 || yn >= n) return null;
  return { z: zn, x: xn, y: yn };
}

/** The metatile (its top-left tile) a tile belongs to. */
export function metatileOf(t: TileCoord): TileCoord {
  return { z: t.z, x: t.x - (t.x % 2), y: t.y - (t.y % 2) };
}

/** The four tiles of a metatile, row by row. */
export function tilesOfMetatile(m: TileCoord): TileCoord[] {
  return [
    { z: m.z, x: m.x, y: m.y },
    { z: m.z, x: m.x + 1, y: m.y },
    { z: m.z, x: m.x, y: m.y + 1 },
    { z: m.z, x: m.x + 1, y: m.y + 1 },
  ];
}

export function lon2x(lon: number, z: number): number {
  return ((lon + 180) / 360) * 2 ** z;
}

export function lat2y(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}

export function x2lon(x: number, z: number): number {
  return (x / 2 ** z) * 360 - 180;
}

export function y2lat(y: number, z: number): number {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

/**
 * Centre of a metatile as [lon, lat]. MapLibre's zoom counts 512 px tiles,
 * so a 512 px view of a 2 × 2 block of 256 px tiles at zoom z is MapLibre
 * zoom z - 1 centred on the block's middle.
 */
export function metatileCenter(m: TileCoord): [number, number] {
  return [x2lon(m.x + 1, m.z), y2lat(m.y + 1, m.z)];
}
