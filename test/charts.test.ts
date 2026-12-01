import { describe, expect, it } from "vitest";
import {
  AUTO,
  fingerprint,
  selectCharts,
  toChartInfo,
  toChartList,
  toSources,
} from "../src/charts.js";
import { buildStyle, PALETTES, SAFETY_DEPTH } from "../src/style.js";
import {
  buildSprite,
  icon,
  LIGHT_COLOURS,
  PATTERNS,
  SHAPES,
  TOPMARKS,
} from "../src/symbols.js";

const ODC = {
  name: "Ostsee (not for navigation)",
  format: "pbf",
  type: "S-57",
  minzoom: 9,
  maxzoom: 17,
  bounds: [24.6, 59.17, 25.3, 59.53],
  url: "/signalk/v1/api/resources/charts/ostsee/{z}/{x}/{y}",
};
const RASTER = {
  name: "OSM",
  format: "png",
  minzoom: 0,
  maxzoom: 18,
  tilemapUrl: "/signalk/v1/api/resources/charts/osm/{z}/{x}/{y}",
};
const ONLINE = {
  name: "Online",
  format: "png",
  url: "https://tiles.example.org/{z}/{x}/{y}.png",
};

describe("chart list", () => {
  it("keeps local vector and raster charts, drops online ones", () => {
    const list = toChartList({
      ostsee: ODC,
      osm: RASTER,
      web: ONLINE,
      junk: 3,
    });
    expect(list.map((c) => [c.id, c.kind])).toEqual([
      ["osm", "raster"],
      ["ostsee", "vector"],
    ]);
    expect(list[1]?.bounds).toEqual(ODC.bounds);
  });

  it("refuses protocol-relative and template-less URLs", () => {
    expect(toChartInfo("a", { ...ODC, url: "//evil/{z}/{x}/{y}" })).toBeNull();
    expect(toChartInfo("a", { ...ODC, url: "/charts/a.mbtiles" })).toBeNull();
  });

  it("auto prefers vector charts, falls back to raster", () => {
    const both = toChartList({ ostsee: ODC, osm: RASTER });
    expect(selectCharts(both, AUTO).map((c) => c.id)).toEqual(["ostsee"]);
    expect(
      selectCharts(toChartList({ osm: RASTER }), AUTO).map((c) => c.id),
    ).toEqual(["osm"]);
    expect(selectCharts(both, "osm").map((c) => c.id)).toEqual(["osm"]);
    expect(selectCharts(both, "nope")).toEqual([]);
  });

  it("changes the fingerprint with the charts and the style", () => {
    const a = toChartList({ ostsee: ODC });
    const b = toChartList({ ostsee: { ...ODC, maxzoom: 16 } });
    expect(fingerprint(a, 1)).toBe(
      fingerprint(toChartList({ ostsee: ODC }), 1),
    );
    expect(fingerprint(a, 1)).not.toBe(fingerprint(b, 1));
    expect(fingerprint(a, 1)).not.toBe(fingerprint(a, 2));
  });
});

describe("style", () => {
  const sources = toSources(toChartList({ ostsee: ODC, osm: RASTER }));

  it("draws areas before symbols and raster underneath", () => {
    const style = buildStyle(
      "day",
      sources,
      "local://glyphs/{fontstack}/{range}.pbf",
      "local://sprite/x",
    );
    const layers = style.layers as { id: string; type: string }[];
    expect(layers[0]?.type).toBe("background");
    expect(layers[1]?.type).toBe("raster");
    const firstSymbol = layers.findIndex(
      (l) => l.type === "symbol" || l.type === "circle",
    );
    const lastFill = layers.map((l) => l.type).lastIndexOf("fill");
    expect(lastFill).toBeLessThan(firstSymbol);
    expect(Object.keys(style.sources as object)).toEqual(["c0", "c1"]);
  });

  it("uses each theme's palette and dims raster at night", () => {
    for (const theme of ["day", "dark", "night"] as const) {
      const style = buildStyle(theme, sources, "g", "s");
      const bg = (style.layers as { paint: Record<string, unknown> }[])[0];
      expect(bg?.paint["background-color"]).toBe(PALETTES[theme].water);
    }
    const night = buildStyle("night", sources, "g", "s").layers as {
      type: string;
      paint: Record<string, unknown>;
    }[];
    expect(
      night.find((l) => l.type === "raster")?.paint["raster-opacity"],
    ).toBe(0.25);
  });

  it("draws bridges, overhead cables, leading lines and landmarks", () => {
    const style = buildStyle("day", sources, "g", "s");
    const drawn = new Set(
      (style.layers as { "source-layer"?: string }[]).map(
        (l) => l["source-layer"],
      ),
    );
    for (const cls of ["BRIDGE", "CBLOHD", "RECTRC", "NAVLNE", "LNDMRK"]) {
      expect(drawn.has(cls), cls).toBe(true);
    }
  });

  it("labels an overhead cable with its safe clearance first", () => {
    const layers = buildStyle("day", sources, "g", "s").layers as {
      id: string;
      filter?: unknown;
      layout?: Record<string, unknown>;
    }[];
    const label = layers.find((l) => l.id.endsWith("-cblohd-clearance"));
    expect(label?.filter).toEqual([
      "any",
      ["has", "VERCSA"],
      ["has", "VERCLR"],
    ]);
    expect(JSON.stringify(label?.layout?.["text-field"])).toContain(
      JSON.stringify(["coalesce", ["get", "VERCSA"], ["get", "VERCLR"]]),
    );
  });

  it("outlines wrecks and obstructions charted as areas or lines", () => {
    const layers = buildStyle("day", sources, "g", "s").layers as {
      "source-layer"?: string;
      type: string;
      filter?: unknown;
    }[];
    for (const cls of ["OBSTRN", "WRECKS"]) {
      const outline = layers.find(
        (l) => l["source-layer"] === cls && l.type === "line",
      );
      expect(outline?.filter).toEqual(["!=", ["geometry-type"], "Point"]);
    }
  });

  it("draws soundings no deeper than the safety depth in the strong colour", () => {
    for (const theme of ["day", "dark", "night"] as const) {
      const layers = buildStyle(theme, sources, "g", "s").layers as {
        id: string;
        paint?: Record<string, unknown>;
      }[];
      const soundings = layers.find((l) => l.id.endsWith("-soundg"));
      expect(soundings?.paint?.["text-color"]).toEqual([
        "case",
        ["<=", ["to-number", ["get", "DEPTH"], 99], SAFETY_DEPTH],
        PALETTES[theme].soundingShallow,
        PALETTES[theme].sounding,
      ]);
    }
  });

  it("keeps night free of anything but reds and black", () => {
    for (const color of Object.values(PALETTES.night)) {
      const [r, g, b] = [1, 3, 5].map((i) =>
        parseInt(color.slice(i, i + 2), 16),
      ) as [number, number, number];
      expect(r).toBeGreaterThanOrEqual(g);
      expect(r).toBeGreaterThanOrEqual(b);
    }
  });
});

describe("symbols", () => {
  it("names only icons the sheet has", () => {
    const sprite = buildSprite(PALETTES.day);
    const style = buildStyle(
      "day",
      toSources(toChartList({ ostsee: ODC })),
      "g",
      "s",
    );
    const names = new Set<string>();
    const walk = (v: unknown): void => {
      if (typeof v === "string" && /^[btld]-/.test(v)) names.add(v);
      else if (Array.isArray(v)) v.forEach(walk);
    };
    for (const l of style.layers as { layout?: Record<string, unknown> }[]) {
      walk(l.layout?.["icon-image"]);
    }
    // Literal names and the prefixes of the names built from data.
    expect(names.size).toBeGreaterThan(0);
    for (const n of names) {
      const known = Object.keys(sprite.index).some(
        (k) => k === n || k.startsWith(n),
      );
      expect(known, n).toBe(true);
    }
  });

  it("has every icon the style can name, per theme", () => {
    for (const theme of ["day", "dark", "night"] as const) {
      const sprite = buildSprite(PALETTES[theme]);
      for (const shape of SHAPES) {
        for (const pattern of PATTERNS) {
          expect(sprite.index[icon.hull(shape, pattern)]).toBeDefined();
        }
      }
      for (const t of TOPMARKS) {
        expect(sprite.index[icon.topmark(t)]).toBeDefined();
      }
      for (const c of LIGHT_COLOURS) {
        expect(sprite.index[icon.light(c)]).toBeDefined();
      }
      for (const d of ["rock", "wreck"]) {
        expect(sprite.index[icon.danger(d)]).toBeDefined();
      }
      expect(sprite.svg.startsWith("<svg")).toBe(true);
    }
    expect(buildSprite(PALETTES.day).id).not.toBe(
      buildSprite(PALETTES.night).id,
    );
  });

  it("draws night symbols in red only", () => {
    const { svg } = buildSprite(PALETTES.night);
    for (const [, r, g, b] of svg.matchAll(
      /#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/g,
    )) {
      const [rr, gg, bb] = [r, g, b].map((h) => parseInt(h ?? "0", 16));
      expect(gg).toBeLessThanOrEqual(rr ?? 0);
      expect(bb).toBeLessThanOrEqual(rr ?? 0);
    }
  });
});
