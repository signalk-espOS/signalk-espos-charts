/**
 * The charts the server offers, from the resources API, reduced to what the
 * renderer needs: a tile URL on this server, vector or raster, zoom range.
 */

import { createHash } from "node:crypto";
import type { ChartSource } from "./style.js";

export interface ChartInfo {
  id: string;
  name: string;
  kind: "vector" | "raster";
  url: string;
  minzoom: number;
  maxzoom: number;
  tileSize?: number;
  bounds?: [number, number, number, number];
  attribution?: string;
}

type Rec = Record<string, unknown>;

function isRec(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const VECTOR_FORMATS = new Set(["pbf", "mvt"]);
const RASTER_FORMATS = new Set(["png", "jpg", "jpeg", "webp"]);

function zoom(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 24
    ? v
    : fallback;
}

/**
 * One entry of `listResources('charts')`. Charts Provider Simple answers
 * with the v2 shape (`url`) and older providers with v1 (`tilemapUrl`).
 * Only tile templates on this server are kept: an online chart's URL points
 * at a third-party service the renderer should not be fetching from.
 */
export function toChartInfo(id: string, raw: unknown): ChartInfo | null {
  if (!isRec(raw)) return null;
  const url =
    typeof raw.url === "string" && raw.url !== ""
      ? raw.url
      : typeof raw.tilemapUrl === "string"
        ? raw.tilemapUrl
        : "";
  if (!url.startsWith("/") || url.startsWith("//")) return null;
  if (!["{z}", "{x}", "{y}"].every((t) => url.includes(t))) return null;
  const format = typeof raw.format === "string" ? raw.format.toLowerCase() : "";
  const kind = VECTOR_FORMATS.has(format)
    ? "vector"
    : RASTER_FORMATS.has(format)
      ? "raster"
      : null;
  if (kind === null) return null;
  const info: ChartInfo = {
    id,
    name: typeof raw.name === "string" && raw.name !== "" ? raw.name : id,
    kind,
    url,
    minzoom: zoom(raw.minzoom, 0),
    maxzoom: zoom(raw.maxzoom, 18),
  };
  if (typeof raw.tileSize === "number" && raw.tileSize > 0) {
    info.tileSize = raw.tileSize;
  }
  if (
    Array.isArray(raw.bounds) &&
    raw.bounds.length === 4 &&
    raw.bounds.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    info.bounds = raw.bounds as [number, number, number, number];
  }
  const attribution =
    typeof raw.attribution === "string"
      ? raw.attribution
      : typeof raw.description === "string"
        ? raw.description
        : undefined;
  if (attribution !== undefined && attribution !== "") {
    info.attribution = attribution.slice(0, 2000);
  }
  return info;
}

export function toChartList(resources: unknown): ChartInfo[] {
  if (!isRec(resources)) return [];
  const out: ChartInfo[] = [];
  for (const [id, raw] of Object.entries(resources)) {
    const info = toChartInfo(id, raw);
    if (info !== null) out.push(info);
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** The id that stands for "every chart that fits" in tile URLs. */
export const AUTO = "auto";

/**
 * The charts a tile request draws. `auto` takes every vector chart, or
 * every raster chart when the server has no vector one; an id takes that
 * chart alone.
 */
export function selectCharts(all: ChartInfo[], id: string): ChartInfo[] {
  if (id !== AUTO) return all.filter((c) => c.id === id);
  const vector = all.filter((c) => c.kind === "vector");
  return vector.length > 0 ? vector : all.filter((c) => c.kind === "raster");
}

export function toSources(charts: ChartInfo[]): ChartSource[] {
  return charts.map((c, i) => {
    const src: ChartSource = {
      key: `c${i}`,
      kind: c.kind,
      url: c.url,
      minzoom: c.minzoom,
      maxzoom: c.maxzoom,
    };
    if (c.tileSize !== undefined) src.tileSize = c.tileSize;
    return src;
  });
}

/**
 * Short hash of what a chart selection draws. Part of the cache path, so a
 * chart that is added, removed or changes its zoom range is drawn anew.
 */
export function fingerprint(charts: ChartInfo[], styleVersion: number): string {
  const h = createHash("sha256");
  h.update(String(styleVersion));
  for (const c of charts) {
    h.update(
      JSON.stringify([c.id, c.kind, c.url, c.minzoom, c.maxzoom, c.bounds]),
    );
  }
  return h.digest("hex").slice(0, 12);
}

/** Chart ids allowed in a cache path: letters, digits, - _ . only. */
export function safeId(id: string): string | null {
  return /^[A-Za-z0-9._-]{1,128}$/.test(id) && !/^\.+$/.test(id) ? id : null;
}
