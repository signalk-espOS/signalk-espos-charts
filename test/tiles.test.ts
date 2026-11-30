import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiskCache } from "../src/cache.js";
import { toChartList } from "../src/charts.js";
import {
  RenderError,
  unpack,
  type RenderRequest,
  type RenderedTile,
} from "../src/renderer.js";
import { TileService } from "../src/tiles.js";

const ODC = {
  name: "ODC",
  format: "pbf",
  minzoom: 9,
  maxzoom: 17,
  url: "/signalk/v1/api/resources/charts/odc/{z}/{x}/{y}",
};

function packed(items: [number, number, Buffer][]): Buffer {
  const parts: Buffer[] = [Buffer.from([items.length])];
  for (const [t, f, d] of items) {
    const h = Buffer.alloc(6);
    h.writeUInt8(t, 0);
    h.writeUInt8(f, 1);
    h.writeUInt32BE(d.length, 2);
    parts.push(h, d);
  }
  return Buffer.concat(parts);
}

describe("unpack", () => {
  it("reads the render server's frames", () => {
    const out = unpack(
      packed([
        [0, 0, Buffer.from("a")],
        [3, 1, Buffer.from("bcd")],
      ]),
    );
    expect(out.map((t) => [t.index, t.format, t.data.toString()])).toEqual([
      [0, "rgb565z", "a"],
      [3, "jpeg", "bcd"],
    ]);
  });

  it("refuses truncated or malformed replies", () => {
    const good = packed([[0, 0, Buffer.from("abc")]]);
    expect(() => unpack(good.subarray(0, good.length - 1))).toThrow();
    expect(() => unpack(Buffer.concat([good, Buffer.from([1])]))).toThrow();
    expect(() => unpack(packed([[4, 0, Buffer.from("a")]]))).toThrow();
    expect(() => unpack(packed([[0, 9, Buffer.from("a")]]))).toThrow();
    expect(() => unpack(Buffer.alloc(0))).toThrow();
  });
});

describe("TileService", () => {
  let dir: string;
  let renders: RenderRequest[];
  let cache: DiskCache;
  let fail: RenderError | null;
  let ready: boolean;
  let allowed: (h: Record<string, string>) => boolean;

  function service(): TileService {
    return new TileService({
      listCharts: () => Promise.resolve(toChartList({ odc: ODC })),
      render: async (req) => {
        renders.push(req);
        if (fail) throw fail;
        await new Promise((r) => setTimeout(r, 5));
        return [0, 1, 2, 3].map((index): RenderedTile => ({
          index,
          format: req.formats[0] ?? "rgb565z",
          data: Buffer.from(`t${index}`),
        }));
      },
      base: () => "http://127.0.0.1:3000",
      cache,
      canRead: (_charts, headers) => Promise.resolve(allowed(headers)),
      ready: () => ready,
    });
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "charts-"));
    cache = new DiskCache(dir, 1 << 20);
    renders = [];
    fail = null;
    ready = true;
    allowed = () => true;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("renders a metatile once and serves its neighbours from the cache", async () => {
    const s = service();
    const [a, b] = await Promise.all([
      s.tile("auto", "day", { z: 14, x: 9301, y: 4700 }, "rgb565z", {
        authorization: "Bearer x",
      }),
      s.tile("auto", "day", { z: 14, x: 9300, y: 4701 }, "rgb565z", {
        authorization: "Bearer x",
      }),
    ]);
    expect(renders).toHaveLength(1);
    expect(renders[0]?.meta).toEqual({ z: 14, x: 9300, y: 4700 });
    expect(renders[0]?.headers).toEqual({ authorization: "Bearer x" });
    expect(a.kind === "tile" && a.data.toString()).toBe("t1");
    expect(b.kind === "tile" && b.data.toString()).toBe("t2");
    const c = await s.tile(
      "auto",
      "day",
      { z: 14, x: 9301, y: 4701 },
      "rgb565z",
      {},
    );
    expect(c.kind === "tile" && c.data.toString()).toBe("t3");
    expect(renders).toHaveLength(1);
    expect(cache.count).toBe(4);
  });

  it("keeps themes apart", async () => {
    const s = service();
    await s.tile("auto", "day", { z: 14, x: 0, y: 0 }, "rgb565z", {});
    await s.tile("auto", "night", { z: 14, x: 0, y: 0 }, "rgb565z", {});
    expect(renders).toHaveLength(2);
    const bg = (r: RenderRequest | undefined): unknown =>
      (r?.style.layers as { paint: Record<string, unknown> }[])[0]?.paint[
        "background-color"
      ];
    expect(bg(renders[0])).not.toBe(bg(renders[1]));
  });

  it("answers unknown charts, zooms far outside and missing credentials", async () => {
    const s = service();
    expect(
      (await s.tile("nope", "day", { z: 14, x: 0, y: 0 }, "rgb565z", {})).kind,
    ).toBe("no-chart");
    expect(
      (await s.tile("auto", "day", { z: 3, x: 0, y: 0 }, "rgb565z", {})).kind,
    ).toBe("out-of-range");
    fail = new RenderError("401", 401);
    expect(
      (await s.tile("auto", "day", { z: 14, x: 0, y: 0 }, "rgb565z", {})).kind,
    ).toBe("unauthorized");
    expect(cache.count).toBe(0);
  });
});

describe("TileService access", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "charts-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("serves cached tiles only to callers who may read the charts, even while the renderer is down", async () => {
    const cache = new DiskCache(dir, 1 << 20);
    let ready = true;
    let renders = 0;
    const s = new TileService({
      listCharts: () => Promise.resolve(toChartList({ odc: ODC })),
      render: (req) => {
        renders++;
        return Promise.resolve(
          [0, 1, 2, 3].map((index): RenderedTile => ({
            index,
            format: req.formats[0] ?? "rgb565z",
            data: Buffer.from(`t${index}`),
          })),
        );
      },
      base: () => "http://127.0.0.1:3000",
      cache,
      canRead: (_c, h) => Promise.resolve(h.authorization === "Bearer ok"),
      ready: () => ready,
    });
    const t = { z: 14, x: 0, y: 0 };
    const ok = { authorization: "Bearer ok" };
    expect((await s.tile("auto", "day", t, "rgb565z", ok)).kind).toBe("tile");
    expect((await s.tile("auto", "day", t, "rgb565z", {})).kind).toBe(
      "unauthorized",
    );
    ready = false;
    expect((await s.tile("auto", "day", t, "rgb565z", ok)).kind).toBe("tile");
    expect(
      (await s.tile("auto", "day", { z: 14, x: 8, y: 8 }, "rgb565z", ok)).kind,
    ).toBe("not-ready");
    expect(renders).toBe(1);
  });
});

describe("DiskCache", () => {
  it("removes temporary files a crash left", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cache-"));
    try {
      await mkdir(join(dir, "a"), { recursive: true });
      await writeFile(join(dir, "a", "1.bin.tmp1-0"), "x");
      await writeFile(join(dir, "a", "2.bin"), "yy");
      const c = new DiskCache(dir, 100);
      await c.load();
      expect(await readdir(join(dir, "a"))).toEqual(["2.bin"]);
      expect(c.bytes).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("evicts the least recently used beyond its budget and reloads from disk", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cache-"));
    try {
      const c = new DiskCache(dir, 30);
      await c.put("a/1.bin", Buffer.alloc(10));
      await c.put("a/2.bin", Buffer.alloc(10));
      await c.put("b/3.bin", Buffer.alloc(10));
      expect(await c.get("a/1.bin")).not.toBeNull();
      await c.put("b/4.bin", Buffer.alloc(10));
      expect(c.bytes).toBeLessThanOrEqual(27);
      expect(await c.get("a/2.bin")).toBeNull();
      expect(await c.get("a/1.bin")).not.toBeNull();
      const again = new DiskCache(dir, 30);
      await again.load();
      expect(again.count).toBe(c.count);
      await again.drop("b/");
      expect(await readdir(dir)).toEqual(["a"]);
      await expect(again.put("../x", Buffer.alloc(1))).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
