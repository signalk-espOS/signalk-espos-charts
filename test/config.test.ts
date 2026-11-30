import { describe, expect, it } from "vitest";
import {
  applyDefaults,
  buildContainerConfig,
  defaultSettings,
  IMAGE,
  OWN_VERSION,
  resolveTag,
} from "../src/config.js";
import { parseHealth } from "../src/service.js";

describe("settings", () => {
  it("fills defaults for an unsaved plugin", () => {
    expect(applyDefaults({})).toEqual(defaultSettings());
    expect(applyDefaults(undefined)).toEqual(defaultSettings());
    expect(defaultSettings().cacheMb).toBe(500);
  });

  it("resets only the invalid field", () => {
    const s = applyDefaults({ cacheMb: -5, aisRangeNm: 3 });
    expect(s.cacheMb).toBe(500);
    expect(s.aisRangeNm).toBe(3);
  });

  it("resolves auto to the plugin's own version", () => {
    expect(resolveTag("auto")).toBe(OWN_VERSION);
    expect(resolveTag("dev")).toBe("dev");
  });

  it("builds a stable host-network container config", () => {
    const a = buildContainerConfig(defaultSettings(), "1.0.0");
    expect(a).toEqual(buildContainerConfig(defaultSettings(), "1.0.0"));
    expect(a.image).toBe(IMAGE);
    expect(a.networkMode).toBe("host");
    expect(a.command).toEqual(["--port", "5016"]);
    expect("ports" in a).toBe(false);
  });
});

describe("parseHealth", () => {
  it("accepts the render server's payload only", () => {
    expect(
      parseHealth({ ok: true, renders: 3, failures: 0, maps: 1, uptime: 9 }),
    ).toEqual({
      ok: true,
      renders: 3,
      failures: 0,
      maps: 1,
      uptime: 9,
    });
    expect(
      parseHealth({ ok: false, renders: 3, failures: 0, maps: 1, uptime: 9 }),
    ).toBeNull();
    expect(parseHealth(null)).toBeNull();
  });
});
