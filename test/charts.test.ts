import { describe, expect, it } from "vitest";
import {
  AUTO,
  fingerprint,
  selectCharts,
  toChartInfo,
  toChartList,
  toSources,
} from "../src/charts.js";
import { buildStyle, PALETTES } from "../src/style.js";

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
      const style = buildStyle(theme, sources, "g");
      const bg = (style.layers as { paint: Record<string, unknown> }[])[0];
      expect(bg?.paint["background-color"]).toBe(PALETTES[theme].water);
    }
    const night = buildStyle("night", sources, "g").layers as {
      type: string;
      paint: Record<string, unknown>;
    }[];
    expect(
      night.find((l) => l.type === "raster")?.paint["raster-opacity"],
    ).toBe(0.25);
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
