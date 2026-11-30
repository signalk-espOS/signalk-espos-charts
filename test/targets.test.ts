import { describe, expect, it } from "vitest";
import {
  buildTargets,
  DEFAULT_RANGE_M,
  MAX_RANGE_M,
  MAX_TARGETS,
  parseTargetsQuery,
} from "../src/targets.js";

const NOW = Date.parse("2026-12-01T08:00:00Z");
const iso = (agoMs: number): string => new Date(NOW - agoMs).toISOString();
const v = (value: unknown, agoMs = 1000): unknown => ({
  value,
  timestamp: iso(agoMs),
});
const rad = (deg: number): number => (deg * Math.PI) / 180;
const KN = 1852 / 3600;

function vessel(
  lat: number,
  lon: number,
  cog?: number,
  sog?: number,
  extra: object = {},
  agoMs = 1000,
): object {
  return {
    navigation: {
      position: v({ latitude: lat, longitude: lon }, agoMs),
      ...(cog === undefined ? {} : { courseOverGroundTrue: v(rad(cog)) }),
      ...(sog === undefined ? {} : { speedOverGround: v(sog * KN) }),
    },
    ...extra,
  };
}

const SELF = "urn:mrn:imo:mmsi:211000001";

function model(
  others: Record<string, object>,
  selfExtra: object = {},
): unknown {
  return { [SELF]: { ...vessel(59.45, 24.75, 0, 0), ...selfExtra }, ...others };
}

const opts = { rangeM: DEFAULT_RANGE_M, limit: MAX_TARGETS, now: NOW };

describe("buildTargets", () => {
  it("answers empty without an own position", () => {
    const r = buildTargets({ [SELF]: {} }, SELF, opts);
    expect(r.ownPosition).toBe(false);
    expect(r.targets).toEqual([]);
  });

  it("sorts danger first, then by range", () => {
    const r = buildTargets(
      model({
        "urn:mrn:imo:mmsi:1": vessel(59.452, 24.75), // close, no motion
        "urn:mrn:imo:mmsi:2": vessel(59.47, 24.75, 180, 10, {
          mmsi: "230000002",
          name: "ALDEBARAN",
          design: { aisShipType: v({ id: 36, name: "Sailing" }) },
        }),
        "urn:mrn:imo:mmsi:3": vessel(59.6, 24.75, 0, 5), // out of range
      }),
      SELF,
      opts,
    );
    expect(r.inRange).toBe(2);
    expect(r.targets.map((t) => t.id)).toEqual(["230000002", "1"]);
    const first = r.targets[0];
    expect(first?.danger).toBe("alarm");
    expect(first?.name).toBe("ALDEBARAN");
    expect(first?.shipType).toBe(36);
    expect(r.targets[1]?.cpa).toBeNull();
  });

  it("drops stale positions and marks lost ones", () => {
    const r = buildTargets(
      model({
        "urn:mrn:imo:mmsi:4": vessel(59.46, 24.75, 0, 0, {}, 10 * 60_000),
        "urn:mrn:imo:mmsi:5": vessel(59.46, 24.76, 0, 0, {}, 30 * 60_000),
      }),
      SELF,
      opts,
    );
    expect(r.targets.map((t) => [t.id, t.lost])).toEqual([["4", true]]);
  });

  it("takes a closestApproach notification over its own judgement", () => {
    const r = buildTargets(
      model(
        { "urn:mrn:imo:mmsi:6": vessel(59.5, 24.75, 0, 3) },
        {
          notifications: {
            navigation: {
              closestApproach: {
                "urn:mrn:imo:mmsi:6": v({ state: "alarm", method: ["sound"] }),
              },
            },
          },
        },
      ),
      SELF,
      opts,
    );
    expect(r.targets[0]?.danger).toBe("alarm");
  });

  it("respects the limit", () => {
    const others: Record<string, object> = {};
    for (let i = 0; i < 150; i++)
      others[`urn:mrn:imo:mmsi:${i}`] = vessel(59.45 + i / 10000, 24.75);
    const r = buildTargets(model(others), SELF, { ...opts, limit: 100 });
    expect(r.inRange).toBe(150);
    expect(r.targets).toHaveLength(100);
  });
});

describe("parseTargetsQuery", () => {
  it("clamps range and limit", () => {
    expect(parseTargetsQuery({})).toEqual({
      rangeM: null,
      limit: MAX_TARGETS,
    });
    expect(parseTargetsQuery({ range: "999999999", limit: "500" })).toEqual({
      rangeM: MAX_RANGE_M,
      limit: MAX_TARGETS,
    });
    expect(parseTargetsQuery({ range: "1000", limit: "5" })).toEqual({
      rangeM: 1000,
      limit: 5,
    });
    expect(parseTargetsQuery({ range: "-1", limit: "x" })).toEqual({
      rangeM: null,
      limit: MAX_TARGETS,
    });
  });
});
