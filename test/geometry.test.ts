import { describe, expect, it } from "vitest";
import {
  approach,
  dangerOf,
  DEFAULT_LIMITS,
  offsetMetres,
} from "../src/cpa.js";
import {
  lat2y,
  lon2x,
  metatileCenter,
  metatileOf,
  parseTile,
  tilesOfMetatile,
  x2lon,
  y2lat,
} from "../src/tilemath.js";

const KN = 1852 / 3600;
const rad = (deg: number): number => (deg * Math.PI) / 180;

describe("tile maths", () => {
  it("parses tiles and refuses anything out of range", () => {
    expect(parseTile("14", "9300", "4700")).toEqual({
      z: 14,
      x: 9300,
      y: 4700,
    });
    expect(parseTile("0", "0", "0")).toBeNull();
    expect(parseTile("21", "0", "0")).toBeNull();
    expect(parseTile("3", "8", "0")).toBeNull();
    expect(parseTile("3", "-1", "0")).toBeNull();
    expect(parseTile("3", "1.5", "0")).toBeNull();
    expect(parseTile(undefined, "1", "1")).toBeNull();
  });

  it("groups tiles into metatiles of four", () => {
    expect(metatileOf({ z: 5, x: 7, y: 4 })).toEqual({ z: 5, x: 6, y: 4 });
    expect(tilesOfMetatile({ z: 5, x: 6, y: 4 })).toEqual([
      { z: 5, x: 6, y: 4 },
      { z: 5, x: 7, y: 4 },
      { z: 5, x: 6, y: 5 },
      { z: 5, x: 7, y: 5 },
    ]);
  });

  it("round-trips coordinates", () => {
    expect(x2lon(lon2x(24.75, 14), 14)).toBeCloseTo(24.75, 9);
    expect(y2lat(lat2y(59.45, 14), 14)).toBeCloseTo(59.45, 9);
    const [lon, lat] = metatileCenter({ z: 1, x: 0, y: 0 });
    expect(lon).toBeCloseTo(0, 9);
    expect(lat).toBeCloseTo(0, 9);
  });
});

describe("closest approach", () => {
  const own = { latitude: 59.45, longitude: 24.75, cog: 0, sog: 0 };

  it("measures offsets on the local plane", () => {
    const [e, n] = offsetMetres(own, { latitude: 59.46, longitude: 24.75 });
    expect(e).toBeCloseTo(0, 6);
    expect(n).toBeCloseTo(1112, 0);
  });

  it("finds a head-on collision course", () => {
    const north = {
      latitude: 59.46,
      longitude: 24.75,
      cog: rad(180),
      sog: 10 * KN,
    };
    const a = approach(own, north);
    expect(a.cpa).toBeLessThan(1);
    expect(a.tcpa).toBeCloseTo(1112 / (10 * KN), 0);
    expect(a.bearing).toBeCloseTo(0, 6);
    expect(dangerOf(a, DEFAULT_LIMITS)).toBe("alarm");
  });

  it("passes a crossing target abeam", () => {
    // 1 nm north, heading east: closest now, 1 nm off.
    const t = {
      latitude: 59.45 + 1 / 60,
      longitude: 24.75,
      cog: rad(90),
      sog: 12 * KN,
    };
    const a = approach(own, t);
    expect(a.tcpa).toBeCloseTo(0, 0);
    expect(a.cpa).toBeCloseTo(1855, -1);
  });

  it("ignores approaches that have passed and still targets", () => {
    const away = { latitude: 59.46, longitude: 24.75, cog: 0, sog: 5 * KN };
    const a = approach(own, away);
    expect(a.tcpa).toBeLessThan(0);
    expect(dangerOf(a, DEFAULT_LIMITS)).toBe("none");
    const still = approach(own, {
      latitude: 59.46,
      longitude: 24.75,
      cog: 0,
      sog: 0,
    });
    expect(still.tcpa).toBeNull();
    expect(still.cpa).toBeCloseTo(still.range, 6);
  });
});
