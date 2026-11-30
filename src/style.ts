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
 * dim cabin, night red on black so the chart keeps night vision. Marks,
 * lights and dangers are icons from the theme's sprite (symbols.ts).
 */

import { BOYSHP, HULL_HEIGHT, icon, PATTERNS, PREFIX } from "./symbols.js";
import type { Theme } from "./tilemath.js";

/** Bumped whenever the drawn result changes, so cached tiles are redrawn. */
export const STYLE_VERSION = 3;
export const FONT = "Noto Sans Regular";
/** Metres; soundings this shallow or shallower are drawn in the strong colour. */
export const SAFETY_DEPTH = 3;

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
  /** Soundings no deeper than the safety depth stand out, as on paper charts. */
  soundingShallow: string;
  halo: string;
  magenta: string;
  danger: string;
  red: string;
  green: string;
  yellow: string;
  /** Outlines and strokes of symbols. */
  black: string;
  /** Black colour bands and topmarks: dark in every theme. */
  markBlack: string;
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
    soundingShallow: "#111111",
    halo: "#ffffff",
    magenta: "#c0168e",
    danger: "#111111",
    red: "#d8261c",
    green: "#169c3a",
    yellow: "#f2c200",
    black: "#111111",
    markBlack: "#111111",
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
    soundingShallow: "#f2f6f9",
    halo: "#0e2537",
    magenta: "#e05bb8",
    danger: "#d8d8d8",
    red: "#e4483d",
    green: "#3fbf5f",
    yellow: "#e0b400",
    black: "#cfcfcf",
    markBlack: "#161616",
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
    soundingShallow: "#c02020",
    halo: "#000000",
    magenta: "#8a1060",
    danger: "#8a1a1a",
    red: "#a01818",
    // Night stays red: a green mark is drawn hollow (black fill, red rim)
    // so it still differs from a red one.
    green: "#000000",
    yellow: "#7a5a00",
    black: "#701010",
    // Like green: black bands are drawn hollow, inside a red outline.
    markBlack: "#000000",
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

const colourList: Expr = ["to-string", ["coalesce", ["get", "COLOUR"], ""]];

/** First code of an S-57 COLOUR list ("3,4,3" → "3"); black when unknown. */
const firstColour: Expr = [
  "match",
  ["slice", ["concat", colourList, ","], 0, 2],
  ...["1", "2", "3", "4", "6"].flatMap((c) => [`${c},`, c]),
  "other",
];

/** The band pattern icon suffix: the whole list when the sheet has it. */
const pattern: Expr = [
  "match",
  colourList,
  ...PATTERNS.flatMap((p) => [p, p.replace(/,/g, "_")]),
  firstColour,
];

const buoyShape: Expr = [
  "match",
  ["to-number", ["coalesce", ["get", "BOYSHP"], 4], 4],
  ...Object.entries(BOYSHP).flatMap(([code, shape]) => [Number(code), shape]),
  "pillar",
];

function vectorLayers(src: string, p: Palette): Layer[] {
  const s = (id: string, layer: string, rest: Layer): Layer => ({
    id: `${src}-${id}`,
    source: src,
    "source-layer": layer,
    ...rest,
  });
  const text = (size: number, field: unknown, color: unknown): Layer => ({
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
  const hulls = (cls: string, shape: Expr | string): Layer =>
    s(`${cls.toLowerCase()}-hull`, cls, {
      type: "symbol",
      layout: {
        "icon-image": ["concat", PREFIX.hull, shape, "-", pattern],
        "icon-anchor": "bottom",
        // The charted position is 2 px above the icon's foot.
        "icon-offset": [0, 2],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });
  // A topmark's mast stands on the hull top, whatever the hull's height.
  const lift = (shape: Expr | string): Expr | number[] =>
    typeof shape === "string"
      ? [0, -(HULL_HEIGHT[shape] ?? 25)]
      : [
          "match",
          shape,
          ...Object.entries(HULL_HEIGHT).flatMap(([name, h]) => [
            name,
            ["literal", [0, -h]],
          ]),
          ["literal", [0, -25]],
        ];
  const topmarks = (
    cls: string,
    shape: Expr | string,
    kind: Expr | string,
    filter?: Expr,
  ): Layer =>
    s(`${cls.toLowerCase()}-top`, cls, {
      type: "symbol",
      ...(filter === undefined ? {} : { filter }),
      layout: {
        "icon-image": ["concat", PREFIX.topmark, kind],
        "icon-anchor": "bottom",
        "icon-offset": lift(shape),
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    });
  const cardinal: Expr = [
    "match",
    ["to-number", ["coalesce", ["get", "CATCAM"], 0], 0],
    1,
    "n",
    2,
    "e",
    3,
    "s",
    4,
    "w",
    "",
  ];
  // Without a known quadrant no topmark at all: a guessed one misleads.
  const hasQuadrant: Expr = [
    "in",
    ["to-number", ["coalesce", ["get", "CATCAM"], 0], 0],
    ["literal", [1, 2, 3, 4]],
  ];
  const marks: Layer[] = [];
  for (const kind of ["LAT", "CAR", "SPP", "ISD", "SAW"]) {
    marks.push(hulls(`BOY${kind}`, buoyShape), hulls(`BCN${kind}`, "stake"));
  }
  const tops: [string, Expr | string, Expr | undefined][] = [
    ["CAR", cardinal, hasQuadrant],
    ["ISD", "isd", undefined],
    ["SAW", "saw", undefined],
    ["SPP", "spp", undefined],
  ];
  for (const [kind, top, filter] of tops) {
    marks.push(
      topmarks(`BOY${kind}`, buoyShape, top, filter),
      topmarks(`BCN${kind}`, "stake", top, filter),
    );
  }
  const dangerIcon = (name: string): Layer => ({
    layout: {
      "icon-image": icon.danger(name),
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  });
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
    // Wrecks and obstructions charted as areas or lines; points get icons.
    ...["OBSTRN", "WRECKS"].map((cls) =>
      s(`${cls.toLowerCase()}-outline`, cls, {
        type: "line",
        filter: ["!=", ["geometry-type"], "Point"],
        paint: {
          "line-color": p.danger,
          "line-width": 1,
          "line-dasharray": [1, 2],
        },
      }),
    ),
    s("bridge", "BRIDGE", {
      type: "line",
      paint: { "line-color": p.coast, "line-width": 2.5 },
    }),
    s("cblohd", "CBLOHD", {
      type: "line",
      paint: {
        "line-color": p.magenta,
        "line-width": 1.5,
        "line-dasharray": [4, 1, 1, 1],
      },
    }),
    // As on paper charts: recommended tracks solid, navigation lines
    // (a leading line's extension, a clearing line) dashed.
    s("rectrc", "RECTRC", {
      type: "line",
      paint: { "line-color": p.black, "line-width": 1 },
    }),
    s("navlne", "NAVLNE", {
      type: "line",
      paint: {
        "line-color": p.black,
        "line-width": 1,
        "line-dasharray": [4, 4],
      },
    }),
    s("soundg", "SOUNDG", {
      type: "symbol",
      ...text(
        11,
        ["number-format", ["get", "DEPTH"], { "max-fraction-digits": 0 }],
        [
          "case",
          ["<=", ["to-number", ["get", "DEPTH"], 99], SAFETY_DEPTH],
          p.soundingShallow,
          p.sounding,
        ],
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
    s("cblohd-clearance", "CBLOHD", {
      type: "symbol",
      filter: ["any", ["has", "VERCSA"], ["has", "VERCLR"]],
      layout: {
        "symbol-placement": "line",
        "text-field": [
          "concat",
          "clr ",
          // The safe clearance (VERCSA) keeps a power cable's arcing margin,
          // so it wins over the physical clearance where both are charted.
          ["to-string", ["coalesce", ["get", "VERCSA"], ["get", "VERCLR"]]],
          " m",
        ],
        "text-font": [FONT],
        "text-size": 10,
      },
      paint: {
        "text-color": p.magenta,
        "text-halo-color": p.halo,
        "text-halo-width": 1.2,
      },
    }),
    s("lndmrk", "LNDMRK", {
      type: "circle",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 3,
        "circle-color": p.label,
        "circle-stroke-color": p.halo,
        "circle-stroke-width": 1,
      },
    }),
    s("uwtroc", "UWTROC", { type: "symbol", ...dangerIcon("rock") }),
    s("wrecks", "WRECKS", {
      type: "symbol",
      filter: ["==", ["geometry-type"], "Point"],
      ...dangerIcon("wreck"),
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
      type: "symbol",
      layout: {
        "icon-image": [
          "match",
          firstColour,
          "1",
          icon.light("1"),
          "3",
          icon.light("3"),
          "4",
          icon.light("4"),
          "6",
          icon.light("6"),
          icon.light("other"),
        ],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    }),
    // Marks after lights, so a buoy stands on its flare.
    ...marks,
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
  sprite: string,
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
    sprite,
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
