/**
 * The AIS targets a panel draws: other vessels around the own one, each
 * with its closest approach, read in-process from the server's data model.
 *
 * A panel does not subscribe to `vessels.*` itself. In a busy harbour that
 * is hundreds of contexts sending deltas, and a panel's stream task would
 * spend its time parsing positions it never draws. Here the server reduces
 * them to the nearest, most dangerous few, a few kilobytes every couple of
 * seconds.
 */

import {
  approach,
  dangerOf,
  DEFAULT_LIMITS,
  type Danger,
  type DangerLimits,
  type Motion,
} from "./cpa.js";

export const MAX_TARGETS = 100;
export const DEFAULT_RANGE_M = 6 * 1852;
export const MAX_RANGE_M = 50 * 1852;
/** A position older than this is a lost target, drawn grey. */
export const LOST_AFTER_MS = 6 * 60_000;
/** A position older than this is left out. */
export const DROP_AFTER_MS = 20 * 60_000;

export interface Target {
  /** MMSI when known, else the context's last segment. */
  id: string;
  name: string | null;
  latitude: number;
  longitude: number;
  /** Radians true, null when unknown. */
  cog: number | null;
  /** m/s, null when unknown. */
  sog: number | null;
  /** Radians true, null when unknown. */
  heading: number | null;
  /** AIS ship type number (design.aisShipType.id), null when unknown. */
  shipType: number | null;
  /** Metres. */
  range: number;
  /** Radians true. */
  bearing: number;
  cpa: number | null;
  tcpa: number | null;
  danger: Danger;
  /** Milliseconds since the position was received. */
  age: number;
  lost: boolean;
}

export interface TargetsReply {
  /** Server time of this answer, ms since the epoch. */
  time: number;
  /** False when the own vessel has no position, so nothing is computed. */
  ownPosition: boolean;
  /** How many vessels were in range before the cap. */
  inRange: number;
  targets: Target[];
}

type Tree = Record<string, unknown>;

function isTree(v: unknown): v is Tree {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function leaf(
  tree: unknown,
  path: string,
): { value: unknown; ts: string | null } {
  let node: unknown = tree;
  for (const seg of path.split(".")) {
    if (!isTree(node)) return { value: undefined, ts: null };
    node = node[seg];
  }
  if (!isTree(node)) return { value: node, ts: null };
  const ts = typeof node.timestamp === "string" ? node.timestamp : null;
  return { value: "value" in node ? node.value : node, ts };
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

interface Position {
  latitude: number;
  longitude: number;
}

function position(v: unknown): Position | null {
  if (!isTree(v)) return null;
  const lat = num(v.latitude);
  const lon = num(v.longitude);
  if (lat === null || lon === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { latitude: lat, longitude: lon };
}

/** Context keys of notifications.navigation.closestApproach.<urn> by state. */
export function notifiedDangers(selfVessel: unknown): Map<string, Danger> {
  const out = new Map<string, Danger>();
  const node = leaf(
    selfVessel,
    "notifications.navigation.closestApproach",
  ).value;
  if (!isTree(node)) return out;
  for (const [key, entry] of Object.entries(node)) {
    // Keyed by the target's context, e.g. urn:mrn:imo:mmsi:230123456.
    const state =
      isTree(entry) && isTree(entry.value) ? entry.value.state : undefined;
    if (state === "alarm" || state === "emergency") out.set(key, "alarm");
    else if (state === "warn" || state === "alert") out.set(key, "warn");
  }
  return out;
}

const RANK: Record<Danger, number> = { alarm: 2, warn: 1, none: 0 };

export interface TargetsOptions {
  rangeM: number;
  limit: number;
  now: number;
  limits?: DangerLimits;
}

/**
 * Builds the reply from the `vessels` subtree of the full model.
 * `selfKey` is the own vessel's key in it (`urn:mrn:imo:mmsi:…`).
 */
export function buildTargets(
  vessels: unknown,
  selfKey: string,
  opts: TargetsOptions,
): TargetsReply {
  const empty: TargetsReply = {
    time: opts.now,
    ownPosition: false,
    inRange: 0,
    targets: [],
  };
  if (!isTree(vessels)) return empty;
  const self = vessels[selfKey];
  const ownPos = position(leaf(self, "navigation.position").value);
  if (ownPos === null) return empty;
  const own: Motion = {
    ...ownPos,
    cog: num(leaf(self, "navigation.courseOverGroundTrue").value) ?? 0,
    sog: num(leaf(self, "navigation.speedOverGround").value) ?? 0,
  };
  const notified = notifiedDangers(self);
  const limits = opts.limits ?? DEFAULT_LIMITS;
  const found: Target[] = [];

  for (const [key, vessel] of Object.entries(vessels)) {
    if (key === selfKey || key === "self") continue;
    const p = leaf(vessel, "navigation.position");
    const pos = position(p.value);
    if (pos === null) continue;
    const received = p.ts === null ? NaN : Date.parse(p.ts);
    const age = Number.isFinite(received)
      ? Math.max(0, opts.now - received)
      : 0;
    if (age > DROP_AFTER_MS) continue;
    const cog = num(leaf(vessel, "navigation.courseOverGroundTrue").value);
    const sog = num(leaf(vessel, "navigation.speedOverGround").value);
    const a = approach(own, { ...pos, cog: cog ?? 0, sog: sog ?? 0 });
    if (a.range > opts.rangeM) continue;
    const lost = age > LOST_AFTER_MS;
    const moving = cog !== null && sog !== null;
    const computed = moving && !lost ? dangerOf(a, limits) : "none";
    const told = notified.get(key) ?? "none";
    const danger = RANK[told] > RANK[computed] ? told : computed;
    const mmsi = leaf(vessel, "mmsi").value;
    const name = leaf(vessel, "name").value;
    const type = leaf(vessel, "design.aisShipType").value;
    found.push({
      id: typeof mmsi === "string" ? mmsi : (key.split(":").pop() ?? key),
      name: typeof name === "string" && name.trim() !== "" ? name.trim() : null,
      ...pos,
      cog,
      sog,
      heading: num(leaf(vessel, "navigation.headingTrue").value),
      shipType: isTree(type) ? num(type.id) : null,
      range: a.range,
      bearing: a.bearing,
      cpa: moving ? a.cpa : null,
      tcpa: moving ? a.tcpa : null,
      danger,
      age,
      lost,
    });
  }

  found.sort(
    (p, q) =>
      RANK[q.danger] - RANK[p.danger] ||
      (p.danger !== "none" ? (p.tcpa ?? Infinity) - (q.tcpa ?? Infinity) : 0) ||
      p.range - q.range,
  );
  return {
    time: opts.now,
    ownPosition: true,
    inRange: found.length,
    targets: found.slice(0, opts.limit),
  };
}

/** Range and limit from query parameters, clamped; rangeM null when unset. */
export function parseTargetsQuery(query: unknown): {
  rangeM: number | null;
  limit: number;
} {
  const q = isTree(query) ? query : {};
  const range = typeof q.range === "string" ? Number(q.range) : NaN;
  const limit = typeof q.limit === "string" ? Number(q.limit) : NaN;
  return {
    rangeM:
      Number.isFinite(range) && range > 0 ? Math.min(range, MAX_RANGE_M) : null,
    limit:
      Number.isInteger(limit) && limit > 0
        ? Math.min(limit, MAX_TARGETS)
        : MAX_TARGETS,
  };
}
