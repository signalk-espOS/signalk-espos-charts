/**
 * Settings, their defaults, and the pure settings → ContainerConfig mapping
 * signalk-container-helper consumes.
 *
 * The render container uses host networking: it fetches source tiles from
 * this Signal K server on loopback and listens on a loopback port only this
 * plugin calls. With `networkMode` set, `ports` and
 * `signalkAccessiblePorts` must stay unset.
 */

import { readFileSync } from "node:fs";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import type { ContainerConfig } from "signalk-container-helper";

export const PLUGIN_ID = "signalk-espos-charts";
export const PLUGIN_NAME = "espOS Charts";
/** Unprefixed; the runtime name is sk-espos-charts. */
export const CONTAINER_NAME = "espos-charts";
export const IMAGE = "ghcr.io/signalk-espos/signalk-espos-charts";
export const GITHUB_REPO = "signalk-espOS/signalk-espos-charts";

/** `imageTag: "auto"` runs the image released with this plugin version. */
export const OWN_VERSION: string = (() => {
  const raw: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof raw === "object" &&
    raw !== null &&
    "version" in raw &&
    typeof (raw as { version: unknown }).version === "string"
  ) {
    return (raw as { version: string }).version;
  }
  throw new Error("package.json has no version field");
})();

const advancedProperties = {
  renderPort: Type.Integer({
    title: "Render port",
    default: 5016,
    minimum: 1,
    maximum: 65535,
    description:
      "Loopback port of the render container. Only this plugin talks to it.",
  }),
  serverUrl: Type.String({
    title: "Signal K server URL for the renderer",
    default: "",
    description:
      "Where the renderer fetches chart tiles from. Empty uses " +
      "http://127.0.0.1 with this server's port.",
  }),
  memoryLimit: Type.String({
    title: "Memory limit",
    default: "768m",
    description: "Hard memory cap of the render container (docker syntax).",
  }),
  restartPolicy: Type.Union(
    [
      Type.Literal("no"),
      Type.Literal("unless-stopped"),
      Type.Literal("always"),
    ],
    { title: "Restart policy", default: "unless-stopped" },
  ),
};

export const AdvancedSchema = Type.Object(advancedProperties, {
  title: "Advanced",
  default: {},
});

export const SettingsSchema = Type.Object({
  imageTag: Type.String({
    title: "Image tag",
    default: "auto",
    description:
      `Tag of ${IMAGE}. 'auto' runs the image released with this plugin ` +
      "version. Set another tag (e.g. 'dev' for a local build) only when " +
      "you know why.",
  }),
  cacheMb: Type.Integer({
    title: "Tile cache (MB)",
    default: 500,
    minimum: 20,
    maximum: 20000,
    description:
      "Disk space for rendered tiles. A tile is drawn once and then " +
      "served from here; the least recently used go first.",
  }),
  aisRangeNm: Type.Number({
    title: "AIS range (nm)",
    default: 6,
    minimum: 0.5,
    maximum: 50,
    description: "Targets farther away than this are not sent to panels.",
  }),
  cpaWarnNm: Type.Number({
    title: "CPA warning (nm)",
    default: 1,
    minimum: 0.05,
    maximum: 10,
    description: "A target closer than this at its CPA is marked yellow.",
  }),
  tcpaWarnMin: Type.Number({
    title: "TCPA warning (min)",
    default: 20,
    minimum: 1,
    maximum: 120,
  }),
  cpaAlarmNm: Type.Number({
    title: "CPA alarm (nm)",
    default: 0.25,
    minimum: 0.01,
    maximum: 5,
    description: "A target closer than this at its CPA is marked red.",
  }),
  tcpaAlarmMin: Type.Number({
    title: "TCPA alarm (min)",
    default: 10,
    minimum: 1,
    maximum: 60,
  }),
  advanced: AdvancedSchema,
});

export type ChartsSettings = Static<typeof SettingsSchema>;

export function defaultSettings(): ChartsSettings {
  const value = Value.Clean(SettingsSchema, Value.Default(SettingsSchema, {}));
  if (!Value.Check(SettingsSchema, value)) {
    throw new Error("SettingsSchema defaults do not satisfy the schema");
  }
  return value;
}

/**
 * Raw plugin config over the defaults. Signal K starts an enabled-by-default
 * plugin with `{}` and never applies schema defaults; an invalid field falls
 * back to its default alone.
 */
export function applyDefaults(raw: unknown): ChartsSettings {
  const candidate = Value.Clean(
    SettingsSchema,
    Value.Convert(
      SettingsSchema,
      Value.Default(SettingsSchema, Value.Clone(raw ?? {})),
    ),
  );
  if (Value.Check(SettingsSchema, candidate)) return candidate;
  const fallback = defaultSettings();
  if (typeof candidate !== "object" || candidate === null) return fallback;
  const repaired = candidate as Record<string, unknown>;
  for (const error of Value.Errors(SettingsSchema, repaired)) {
    const field = error.instancePath.split("/")[1];
    if (field !== undefined && field in fallback) {
      repaired[field] = fallback[field as keyof ChartsSettings];
    }
  }
  for (const key of Object.keys(fallback) as (keyof ChartsSettings)[]) {
    if (!(key in repaired)) repaired[key] = fallback[key];
  }
  return Value.Check(SettingsSchema, repaired) ? repaired : fallback;
}

export function resolveTag(requested: string): string {
  return requested === "auto" ? OWN_VERSION : requested;
}

export function isSemverTag(tag: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(tag);
}

/**
 * Pure and stable: the `command` array is always complete, so
 * signalk-container's drift detection never sees a change that is not one.
 */
export function buildContainerConfig(
  settings: ChartsSettings,
  tag: string,
): ContainerConfig {
  const adv = settings.advanced;
  return {
    image: IMAGE,
    tag,
    command: ["--port", String(adv.renderPort)],
    networkMode: "host",
    restart: adv.restartPolicy,
    resources: {
      memory: adv.memoryLimit,
      memorySwap: adv.memoryLimit,
    },
  };
}
