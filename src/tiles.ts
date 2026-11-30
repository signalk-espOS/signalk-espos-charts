/**
 * Serving one tile: from the disk cache when it is there, otherwise drawn
 * by the renderer with its metatile, and all four tiles cached.
 */

import { createHash } from "node:crypto";
import { DiskCache } from "./cache.js";
import {
  fingerprint,
  selectCharts,
  toSources,
  type ChartInfo,
} from "./charts.js";
import {
  RenderError,
  type RenderedTile,
  type RenderRequest,
  type TileFormat,
} from "./renderer.js";
import { buildStyle, PALETTES, STYLE_VERSION } from "./style.js";
import { buildSprite, type Sprite } from "./symbols.js";
import {
  metatileOf,
  tilesOfMetatile,
  type Theme,
  type TileCoord,
} from "./tilemath.js";

export const GLYPHS_URL = "local://glyphs/{fontstack}/{range}.pbf";
const CHART_LIST_TTL_MS = 30_000;
const sprites = new Map<Theme, Sprite>();

function spriteOf(theme: Theme): Sprite {
  let sprite = sprites.get(theme);
  if (sprite === undefined) {
    sprite = buildSprite(PALETTES[theme]);
    sprites.set(theme, sprite);
  }
  return sprite;
}
const ACCESS_TTL_MS = 60_000;
const MAX_ACCESS_ENTRIES = 256;

export interface TileResult {
  data: Buffer;
  etag: string;
}

export type TileOutcome =
  | ({ kind: "tile" } & TileResult)
  | { kind: "no-chart" }
  | { kind: "out-of-range" }
  | { kind: "unauthorized" }
  | { kind: "not-ready" };

export interface TileServiceDeps {
  listCharts(): Promise<ChartInfo[]>;
  render(req: RenderRequest): Promise<RenderedTile[]>;
  base(): string;
  cache: DiskCache;
  /**
   * Whether these credentials may read these charts. Asked before a cached
   * tile is served, since the cache is shared by every caller.
   */
  canRead(
    charts: ChartInfo[],
    headers: Record<string, string>,
  ): Promise<boolean>;
  /** False while the renderer cannot draw; cached tiles are still served. */
  ready(): boolean;
  now?: () => number;
}

export function cacheKey(
  fp: string,
  theme: Theme,
  t: TileCoord,
  format: TileFormat,
): string {
  return `${fp}/${theme}/${t.z}/${t.x}/${t.y}.${format}`;
}

/** A short, non-reversible id of a caller's credentials. */
export function credentialId(headers: Record<string, string>): string {
  const parts = Object.keys(headers)
    .sort()
    .map((k) => `${k}:${headers[k] ?? ""}`);
  return createHash("sha256")
    .update(parts.join("\n"))
    .digest("hex")
    .slice(0, 16);
}

export class TileService {
  private charts: ChartInfo[] = [];
  private chartsAt = -Infinity;
  private chartsLoading: Promise<ChartInfo[]> | null = null;
  private readonly inFlight = new Map<string, Promise<RenderedTile[]>>();
  private readonly access = new Map<string, { ok: boolean; at: number }>();

  constructor(private readonly deps: TileServiceDeps) {}

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  async chartList(): Promise<ChartInfo[]> {
    if (this.now() - this.chartsAt < CHART_LIST_TTL_MS) return this.charts;
    this.chartsLoading ??= this.deps
      .listCharts()
      .then((list) => {
        this.charts = list;
        this.chartsAt = this.now();
        return list;
      })
      .finally(() => {
        this.chartsLoading = null;
      });
    return this.chartsLoading;
  }

  private async canRead(
    selection: ChartInfo[],
    fp: string,
    who: string,
    headers: Record<string, string>,
  ): Promise<boolean> {
    const key = `${fp}/${who}`;
    const seen = this.access.get(key);
    if (seen !== undefined && this.now() - seen.at < ACCESS_TTL_MS) {
      return seen.ok;
    }
    const ok = await this.deps.canRead(selection, headers);
    this.access.delete(key);
    this.access.set(key, { ok, at: this.now() });
    while (this.access.size > MAX_ACCESS_ENTRIES) {
      const oldest = this.access.keys().next().value;
      if (oldest === undefined) break;
      this.access.delete(oldest);
    }
    return ok;
  }

  async tile(
    chartId: string,
    theme: Theme,
    t: TileCoord,
    format: TileFormat,
    headers: Record<string, string>,
  ): Promise<TileOutcome> {
    const selection = selectCharts(await this.chartList(), chartId);
    if (selection.length === 0) return { kind: "no-chart" };
    const minzoom = Math.min(...selection.map((c) => c.minzoom));
    // Vector tiles stay sharp when overzoomed, so only a raster-only
    // selection is bounded above by its charts.
    const maxzoom = selection.some((c) => c.kind === "vector")
      ? 20
      : Math.max(...selection.map((c) => c.maxzoom)) + 2;
    if (t.z < Math.max(1, minzoom - 3) || t.z > maxzoom) {
      return { kind: "out-of-range" };
    }
    const fp = fingerprint(selection, STYLE_VERSION);
    const key = cacheKey(fp, theme, t, format);
    const etag = `"${fp}-${theme}-${t.z}-${t.x}-${t.y}-${format}"`;
    const who = credentialId(headers);
    if (!(await this.canRead(selection, fp, who, headers))) {
      return { kind: "unauthorized" };
    }
    const cached = await this.deps.cache.get(key);
    if (cached !== null) return { kind: "tile", data: cached, etag };
    if (!this.deps.ready()) return { kind: "not-ready" };

    const meta = metatileOf(t);
    // Per caller: a render runs with its starter's credentials, so a caller
    // joining it would get the starter's answer, refusal included.
    const flightKey = `${cacheKey(fp, theme, meta, format)}#${who}`;
    let job = this.inFlight.get(flightKey);
    if (job === undefined) {
      job = this.deps
        .render({
          style: buildStyle(
            theme,
            toSources(selection),
            GLYPHS_URL,
            `local://sprite/${spriteOf(theme).id}`,
          ),
          sprite: spriteOf(theme),
          meta,
          formats: [format],
          base: this.deps.base(),
          headers,
        })
        .then(async (tiles) => {
          const coords = tilesOfMetatile(meta);
          for (const r of tiles) {
            const c = coords[r.index];
            if (c !== undefined) {
              await this.deps.cache.put(
                cacheKey(fp, theme, c, r.format),
                r.data,
              );
            }
          }
          return tiles;
        })
        .finally(() => this.inFlight.delete(flightKey));
      this.inFlight.set(flightKey, job);
    }
    let tiles: RenderedTile[];
    try {
      tiles = await job;
    } catch (err) {
      if (err instanceof RenderError && err.status === 401) {
        this.access.set(`${fp}/${who}`, { ok: false, at: this.now() });
        return { kind: "unauthorized" };
      }
      if (err instanceof RenderError && err.status === 503) {
        return { kind: "not-ready" };
      }
      throw err;
    }
    const index = (t.y - meta.y) * 2 + (t.x - meta.x);
    const mine = tiles.find((r) => r.index === index && r.format === format);
    if (mine === undefined) throw new Error("renderer left out a tile");
    return { kind: "tile", data: Buffer.from(mine.data), etag };
  }
}
