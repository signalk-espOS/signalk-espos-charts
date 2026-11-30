/**
 * The MapLibre style the renderer draws charts with, built per theme.
 *
 * Vector charts follow the S-57 schema GDAL exports: one layer per object
 * class (DEPARE, SOUNDG, BOYLAT, …). Open Data Charts and the ENCs Charts
 * Provider Simple converts both use it (open-data-charts
 * docs/tile-schema.md), so one style serves both. Raster charts go
 * underneath as plain raster layers.
 *
 * The palettes follow the panel's themes: day for sunlight, dark for a
 * dim cabin, night red on black so the chart keeps night vision. Symbols
 * are drawn from circles and glyphs for now, so the renderer needs no
 * sprite sheet.
 */

import type { Theme } from "./tilemath.js";

/** Bumped whenever the drawn result changes, so cached tiles are redrawn. */
export const STYLE_VERSION = 1;
export const FONT = "Noto Sans Regular";

export interface Palette {
  water: string;
  dry: string;
  d2: string;
  d5: string;
  d10: string;
  deep: string;
  unsurveyed: string;
  land: string;
  coast: string;
  building: string;
  contour: string;
  sounding: string;
  halo: string;
  magenta: string;
  danger: string;
  red: string;
  green: string;
  yellow: string;
  black: string;
  white: string;
  label: string;
}

export const PALETTES: Record<Theme, Palette> = {
  day: {
    water: "#ffffff",
    dry: "#a7c58f",
    d2: "#7fbde3",
    d5: "#99cdec",
    d10: "#c4e3f4",
    deep: "#ffffff",
    unsurveyed: "#e8e8e8",
    land: "#f0dfa8",
    coast: "#5a4a2a",
    building: "#a8946a",
    contour: "#6f97b0",
    sounding: "#3d4d5c",
    halo: "#ffffff",
    magenta: "#c0168e",
    danger: "#111111",
    red: "#d8261c",
    green: "#169c3a",
    yellow: "#f2c200",
    black: "#111111",
    white: "#f4f4f4",
    label: "#3a3020",
  },
  dark: {
    water: "#0e2537",
    dry: "#3c5034",
    d2: "#2a6d93",
    d5: "#22597a",
    d10: "#1a4562",
    deep: "#0e2537",
    unsurveyed: "#2a2f35",
    land: "#3b3420",
    coast: "#9b8a5f",
    building: "#5c5236",
    contour: "#4d7894",
    sounding: "#a9bccb",
    halo: "#0e2537",
    magenta: "#e05bb8",
    danger: "#d8d8d8",
    red: "#e4483d",
    green: "#3fbf5f",
    yellow: "#e0b400",
    black: "#cfcfcf",
    white: "#e8e8e8",
    label: "#c9b98f",
  },
  night: {
    water: "#000000",
    dry: "#1a0400",
    d2: "#2a0000",
    d5: "#1c0000",
    d10: "#110000",
    deep: "#000000",
    unsurveyed: "#0a0a0a",
    land: "#140800",
    coast: "#6a1010",
    building: "#3a0a0a",
    contour: "#4a0808",
    sounding: "#8a1a1a",
    halo: "#000000",
    magenta: "#8a1060",
    danger: "#8a1a1a",
    red: "#a01818",
    // Night stays red: a green mark is drawn hollow (black fill, red rim)
    // so it still differs from a red one.
    green: "#000000",
    yellow: "#7a5a00",
    black: "#701010",
    white: "#6a2020",
    label: "#7a1a1a",
  },
};

export interface ChartSource {
  /** Stable id, used as the source name. */
  key: string;
  kind: "vector" | "raster";
  /** Tile URL template; relative URLs resolve against the server. */
  url: string;
  minzoom: number;
  maxzoom: number;
  /** Raster tile size in px (256 unless the chart says otherwise). */
  tileSize?: number;
}

type Layer = Record<string, unknown>;
type Expr = unknown[];

/** First colour of an S-57 COLOUR list ("3,4,3" → 3) as a palette colour. */
function topColour(p: Palette): Expr {
  return [
    "match",
    ["slice", ["concat", ["to-string", ["get", "COLOUR"]], ","], 0, 2],
    "1,",
    p.white,
    "2,",
    p.black,
    "3,",
    p.red,
    "4,",
    p.green,
    "6,",
    p.yellow,
    p.black,
  ];
}

function vectorLayers(src: string, p: Palette): Layer[] {
  const s = (id: string, layer: string, rest: Layer): Layer => ({
    id: `${src}-${id}`,
    source: src,
    "source-layer": layer,
    ...rest,
  });
  const text = (size: number, field: unknown, color: string): Layer => ({
    layout: {
      "text-field": field,
      "text-font": [FONT],
      "text-size": size,
    },
    paint: {
      "text-color": color,
      "text-halo-color": p.halo,
      "text-halo-width": 1.2,
    },
  });
  const depthFill = [
    "step",
    ["to-number", ["get", "DRVAL1"], 99],
    p.dry,
    0,
    p.d2,
    2,
    p.d5,
    5,
    p.d10,
    10,
    p.deep,
  ];
  const marks = [
    "BOYLAT",
    "BOYCAR",
    "BOYSPP",
    "BOYISD",
    "BOYSAW",
    "BCNLAT",
    "BCNCAR",
    "BCNSPP",
    "BCNISD",
    "BCNSAW",
  ];
  return [
    s("depare", "DEPARE", { type: "fill", paint: { "fill-color": depthFill } }),
    s("drgare", "DRGARE", { type: "fill", paint: { "fill-color": depthFill } }),
    s("unsare", "UNSARE", {
      type: "fill",
      paint: { "fill-color": p.unsurveyed },
    }),
    s("depcnt", "DEPCNT", {
      type: "line",
      paint: { "line-color": p.contour, "line-width": 0.8 },
    }),
    s("lndare", "LNDARE", { type: "fill", paint: { "fill-color": p.land } }),
    s("buisgl", "BUISGL", {
      type: "fill",
      paint: { "fill-color": p.building },
    }),
    s("ponton", "PONTON", { type: "fill", paint: { "fill-color": p.coast } }),
    s("slcons", "SLCONS", {
      type: "line",
      paint: { "line-color": p.coast, "line-width": 2 },
    }),
    s("coalne", "COALNE", {
      type: "line",
      paint: { "line-color": p.coast, "line-width": 1.2 },
    }),
    s("tsezne", "TSEZNE", {
      type: "fill",
      paint: { "fill-color": p.magenta, "fill-opacity": 0.15 },
    }),
    s("tssbnd", "TSSBND", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1.5,
        "line-dasharray": [6, 3],
      },
    }),
    s("tselne", "TSELNE", {
      type: "line",
      paint: { "line-color": p.magenta, "line-width": 3, "line-opacity": 0.4 },
    }),
    s("resare", "RESARE", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1,
        "line-dasharray": [4, 3],
      },
    }),
    s("achare", "ACHARE", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1,
        "line-dasharray": [2, 2],
      },
    }),
    s("cblsub", "CBLSUB", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1,
        "line-dasharray": [1, 3],
      },
    }),
    s("pipsol", "PIPSOL", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1,
        "line-dasharray": [3, 2, 1, 2],
      },
    }),
    s("soundg", "SOUNDG", {
      type: "symbol",
      ...text(
        11,
        ["number-format", ["get", "DEPTH"], { "max-fraction-digits": 0 }],
        p.sounding,
      ),
    }),
    s("valdco", "DEPCNT", {
      type: "symbol",
      layout: {
        "symbol-placement": "line",
        "text-field": ["to-string", ["get", "VALDCO"]],
        "text-font": [FONT],
        "text-size": 10,
      },
      paint: {
        "text-color": p.contour,
        "text-halo-color": p.halo,
        "text-halo-width": 1.2,
      },
    }),
    s("uwtroc", "UWTROC", {
      type: "symbol",
      layout: {
        "text-field": "+",
        "text-font": [FONT],
        "text-size": 15,
        "text-allow-overlap": true,
      },
      paint: { "text-color": p.danger },
    }),
    s("wrecks", "WRECKS", {
      type: "symbol",
      filter: ["==", ["geometry-type"], "Point"],
      layout: {
        "text-field": "#",
        "text-font": [FONT],
        "text-size": 13,
        "text-allow-overlap": true,
      },
      paint: { "text-color": p.danger },
    }),
    s("obstrn", "OBSTRN", {
      type: "circle",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 4,
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": p.danger,
        "circle-stroke-width": 1,
      },
    }),
    s("lights", "LIGHTS", {
      type: "circle",
      paint: {
        "circle-radius": 6,
        "circle-color": p.magenta,
        "circle-opacity": 0.55,
      },
    }),
    ...marks.map((m) =>
      s(m.toLowerCase(), m, {
        type: "circle",
        paint: {
          "circle-radius": m.startsWith("BCN") ? 3.5 : 4.5,
          "circle-color": topColour(p),
          "circle-stroke-color": p.black,
          "circle-stroke-width": 1,
        },
      }),
    ),
    s("names", "SEAARE", {
      type: "symbol",
      ...text(12, ["get", "OBJNAM"], p.label),
    }),
    s("lndrgn", "LNDRGN", {
      type: "symbol",
      ...text(12, ["get", "OBJNAM"], p.label),
    }),
  ];
}

export function buildStyle(
  theme: Theme,
  sources: readonly ChartSource[],
  glyphs: string,
): Record<string, unknown> {
  const p = PALETTES[theme];
  const styleSources: Record<string, unknown> = {};
  const raster: Layer[] = [];
  const vector: Layer[] = [];
  for (const src of sources) {
    if (src.kind === "raster") {
      styleSources[src.key] = {
        type: "raster",
        tiles: [src.url],
        tileSize: src.tileSize ?? 256,
        minzoom: src.minzoom,
        maxzoom: src.maxzoom,
      };
      raster.push({
        id: `${src.key}-raster`,
        type: "raster",
        source: src.key,
        // Night: a raster chart has no night palette of its own, so it is
        // drawn faint over black, which keeps it readable but not bright.
        paint: theme === "night" ? { "raster-opacity": 0.25 } : {},
      });
    } else {
      styleSources[src.key] = {
        type: "vector",
        tiles: [src.url],
        minzoom: src.minzoom,
        maxzoom: src.maxzoom,
      };
      vector.push(...vectorLayers(src.key, p));
    }
  }
  // Symbols of every chart after the areas of every chart, so a second
  // chart's depth areas never cover the first one's buoys.
  const isSymbol = (l: Layer): boolean =>
    l.type === "symbol" || l.type === "circle";
  return {
    version: 8,
    glyphs,
    sources: styleSources,
    layers: [
      {
        id: "background",
        type: "background",
        paint: { "background-color": p.water },
      },
      ...raster,
      ...vector.filter((l) => !isSymbol(l)),
      ...vector.filter(isSymbol),
    ],
  };
}
