/**
 * Closest point of approach between the own vessel and a target, on a flat
 * local plane around the own position. Over the few miles AIS targets
 * matter at, the error of the flat plane is far below what the positions
 * themselves are accurate to.
 */

const EARTH_RADIUS_M = 6_371_000;

export interface Motion {
  /** Degrees. */
  latitude: number;
  /** Degrees. */
  longitude: number;
  /** Course over ground, radians true. */
  cog: number;
  /** Speed over ground, m/s. */
  sog: number;
}

export interface Approach {
  /** Distance now, metres. */
  range: number;
  /** Bearing from own vessel to the target, radians true. */
  bearing: number;
  /** Distance at the closest point, metres. */
  cpa: number;
  /**
   * Seconds to the closest point; negative once it has passed. Null when
   * the two move alike, so the distance never changes.
   */
  tcpa: number | null;
}

function velocity(m: Motion): [number, number] {
  return [m.sog * Math.sin(m.cog), m.sog * Math.cos(m.cog)];
}

/** East and north offsets of `to` from `from`, metres. */
export function offsetMetres(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
): [number, number] {
  const lat0 = (from.latitude * Math.PI) / 180;
  let dLon = to.longitude - from.longitude;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const east = ((dLon * Math.PI) / 180) * Math.cos(lat0) * EARTH_RADIUS_M;
  const north =
    (((to.latitude - from.latitude) * Math.PI) / 180) * EARTH_RADIUS_M;
  return [east, north];
}

export function approach(own: Motion, target: Motion): Approach {
  const [dx, dy] = offsetMetres(own, target);
  const [ox, oy] = velocity(own);
  const [tx, ty] = velocity(target);
  const vx = tx - ox;
  const vy = ty - oy;
  const range = Math.hypot(dx, dy);
  let bearing = Math.atan2(dx, dy);
  if (bearing < 0) bearing += 2 * Math.PI;
  const v2 = vx * vx + vy * vy;
  if (v2 < 1e-6) return { range, bearing, cpa: range, tcpa: null };
  const tcpa = -(dx * vx + dy * vy) / v2;
  const cx = dx + vx * tcpa;
  const cy = dy + vy * tcpa;
  return { range, bearing, cpa: Math.hypot(cx, cy), tcpa };
}

export type Danger = "none" | "warn" | "alarm";

export interface DangerLimits {
  /** CPA below which a target is a warning, metres. */
  warnCpa: number;
  /** TCPA within which that counts, seconds. */
  warnTcpa: number;
  alarmCpa: number;
  alarmTcpa: number;
}

export const DEFAULT_LIMITS: DangerLimits = {
  warnCpa: 1852, // 1 nm
  warnTcpa: 20 * 60,
  alarmCpa: 0.25 * 1852,
  alarmTcpa: 10 * 60,
};

/** Display danger of an approach: only an approach still ahead counts. */
export function dangerOf(a: Approach, limits: DangerLimits): Danger {
  if (a.tcpa === null || a.tcpa < 0) return "none";
  if (a.cpa <= limits.alarmCpa && a.tcpa <= limits.alarmTcpa) return "alarm";
  if (a.cpa <= limits.warnCpa && a.tcpa <= limits.warnTcpa) return "warn";
  return "none";
}
