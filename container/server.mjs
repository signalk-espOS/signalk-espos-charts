// SPDX-License-Identifier: Apache-2.0
//
// Render server of signalk-espos-charts. Draws one 2 x 2 metatile of a chart
// style with MapLibre Native and answers with its four 256 px tiles, packed
// as RGB565 + zlib (and JPEG when asked). Listens on loopback only; the
// plugin is its one client.
//
// POST /render  {style, z, x, y, formats, base, headers, sprite?}
//   -> 200 application/octet-stream:
//        u8 count, then per item: u8 tile (0..3, row order), u8 format
//        (0 rgb565z, 1 jpeg), u32 BE length, bytes
//   -> 401 when a source tile needed credentials the request did not carry
// GET  /health  -> {ok, renders, failures, maps, uptime}

import http from "node:http";
import https from "node:https";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import zlib from "node:zlib";
import { parseArgs } from "node:util";
import mbgl from "@maplibre/maplibre-gl-native";
import sharp from "sharp";

const { values: args } = parseArgs({
  options: {
    port: { type: "string", default: "5016" },
    fonts: { type: "string", default: "/app/fonts" },
    "max-maps": { type: "string", default: "6" },
  },
});
const PORT = Number(args.port);
const FONTS = args.fonts;
const MAX_MAPS = Number(args["max-maps"]);
const META = 512;
const BUFFER = 128;
const VIEW = META + 2 * BUFFER;
const SOURCE_TIMEOUT_MS = 15_000;
const MAX_BODY = 1 << 20;
// About a screen of metatiles. Beyond that the plugin's 60 s wait would run
// out before the job is reached, so it is refused at once instead.
const MAX_QUEUE = 16;
const FORMATS = { rgb565z: 0, jpeg: 1 };

const stats = { renders: 0, failures: 0, started: Date.now() };

// The request callback has no per-render argument, so it reads the render
// in progress from here. Renders run one at a time (the queue below), which
// keeps this unambiguous and the CPU use of a Pi predictable.
let current = null;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

// GET on the Signal K server. With TLS on, its certificate never names
// 127.0.0.1, so verification is skipped for loopback hosts only.
function getOwnServer(target, headers) {
  const tls = target.protocol === "https:";
  const options = { method: "GET", headers };
  if (tls && LOOPBACK.has(target.hostname)) options.rejectUnauthorized = false;
  return new Promise((resolve, reject) => {
    const req = (tls ? https : http).request(target, options, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, data: Buffer.concat(chunks) }),
      );
      res.on("error", reject);
    });
    req.setTimeout(SOURCE_TIMEOUT_MS, () =>
      req.destroy(new Error("source tile timed out")),
    );
    req.on("error", reject);
    req.end();
  });
}

async function fetchSource(url) {
  const ctx = current;
  const target = new URL(url, ctx.base);
  let status;
  let data;
  // Credentials go only to the server the plugin named, never elsewhere.
  if (target.origin === new URL(ctx.base).origin) {
    const headers = {};
    for (const [k, v] of Object.entries(ctx.headers ?? {})) {
      if (typeof v === "string" && v !== "") headers[k] = v;
    }
    ({ status, data } = await getOwnServer(target, headers));
  } else {
    const res = await fetch(target, {
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
    status = res.status;
    data = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  }
  if (status === 401 || status === 403) {
    ctx.unauthorized = true;
    return null;
  }
  if (status === 404 || status === 204) return null;
  if (status < 200 || status > 299) throw new Error(`source tile ${status}`);
  // MBTiles store vector tiles gzipped; a server that sends them without
  // Content-Encoding leaves the gzip to us.
  if (data.length > 2 && data[0] === 0x1f && data[1] === 0x8b) {
    data = zlib.gunzipSync(data);
  }
  return data;
}

async function glyphs(url) {
  const m = /^local:\/\/glyphs\/([^/]+)\/(\d+-\d+)\.pbf$/.exec(url);
  if (!m) return null;
  const stack = decodeURIComponent(m[1]).split(",")[0];
  if (stack.includes("/") || stack.includes("..")) return null;
  try {
    return await readFile(`${FONTS}/${stack}/${m[2]}.pbf`);
  } catch {
    return null;
  }
}

// Symbol sheets by id, rasterised once. One per theme in practice.
const sprites = new Map();
const MAX_SPRITES = 8;

async function addSprite(sprite) {
  if (sprites.has(sprite.id)) return;
  const png = await sharp(Buffer.from(sprite.svg)).png().toBuffer();
  sprites.set(sprite.id, {
    png,
    json: Buffer.from(JSON.stringify(sprite.index)),
  });
  while (sprites.size > MAX_SPRITES) {
    sprites.delete(sprites.keys().next().value);
  }
}

async function spriteFile(url) {
  const m = /^local:\/\/sprite\/([0-9a-f]+)\.(json|png)$/.exec(url);
  const sprite = m ? sprites.get(m[1]) : undefined;
  if (!sprite) return null;
  return m[2] === "json" ? sprite.json : sprite.png;
}

function request(req, callback) {
  const job = req.url.startsWith("local://glyphs/")
    ? glyphs(req.url)
    : req.url.startsWith("local://sprite/")
      ? spriteFile(req.url)
      : fetchSource(req.url);
  job.then(
    (data) => callback(null, data ? { data } : {}),
    (err) => callback(err),
  );
}

// Maps are expensive to create (style parsing, GL context), so one is kept
// per style, least recently used released first.
const maps = new Map();

function mapFor(styleText) {
  const key = createHash("sha256").update(styleText).digest("hex");
  let map = maps.get(key);
  if (map) {
    maps.delete(key);
    maps.set(key, map);
    return map;
  }
  map = new mbgl.Map({ request, ratio: 1, mode: "tile" });
  map.load(JSON.parse(styleText));
  maps.set(key, map);
  while (maps.size > MAX_MAPS) {
    const [oldKey, old] = maps.entries().next().value;
    maps.delete(oldKey);
    old.release();
  }
  return map;
}

function lonOf(x, z) {
  return (x / 2 ** z) * 360 - 180;
}
function latOf(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}

function toRgb565(rgba, stride, left, top) {
  const out = Buffer.allocUnsafe(256 * 256 * 2);
  let o = 0;
  for (let row = 0; row < 256; row++) {
    let i = ((top + row) * stride + left) * 4;
    for (let col = 0; col < 256; col++, i += 4, o += 2) {
      out.writeUInt16LE(
        ((rgba[i] >> 3) << 11) | ((rgba[i + 1] >> 2) << 5) | (rgba[i + 2] >> 3),
        o,
      );
    }
  }
  return out;
}

async function render(job) {
  if (job.sprite) await addSprite(job.sprite);
  const map = mapFor(job.styleText);
  current = { base: job.base, headers: job.headers, unauthorized: false };
  try {
    const center = [lonOf(job.x + 1, job.z), latOf(job.y + 1, job.z)];
    const pixels = await new Promise((resolve, reject) =>
      map.render(
        { zoom: job.z - 1, center, width: VIEW, height: VIEW },
        (err, buf) => (err ? reject(err) : resolve(buf)),
      ),
    );
    if (current.unauthorized) return { unauthorized: true };
    const items = [];
    for (let t = 0; t < 4; t++) {
      const left = BUFFER + (t % 2) * 256;
      const top = BUFFER + Math.floor(t / 2) * 256;
      if (job.formats.includes("rgb565z")) {
        const raw = toRgb565(pixels, VIEW, left, top);
        items.push([t, FORMATS.rgb565z, zlib.deflateSync(raw, { level: 9 })]);
      }
      if (job.formats.includes("jpeg")) {
        const jpg = await sharp(pixels, {
          raw: { width: VIEW, height: VIEW, channels: 4 },
        })
          .extract({ left, top, width: 256, height: 256 })
          .removeAlpha()
          .jpeg({ quality: 90, chromaSubsampling: "4:4:4" })
          .toBuffer();
        items.push([t, FORMATS.jpeg, jpg]);
      }
    }
    return { items };
  } finally {
    current = null;
  }
}

let queue = Promise.resolve();
let waiting = 0;

class Abandoned extends Error {}

// `gone()` says the client hung up; such a job is skipped when its turn
// comes, so a backlog of abandoned work never holds up live requests.
function enqueue(job, gone) {
  waiting++;
  const run = queue.then(() => {
    waiting--;
    if (gone()) throw new Abandoned("client gone");
    return render(job);
  });
  queue = run.catch(() => undefined);
  return run;
}

function pack(items) {
  const parts = [Buffer.from([items.length])];
  for (const [tile, format, data] of items) {
    const head = Buffer.alloc(6);
    head.writeUInt8(tile, 0);
    head.writeUInt8(format, 1);
    head.writeUInt32BE(data.length, 2);
    parts.push(head, data);
  }
  return Buffer.concat(parts);
}

function spriteOf(v) {
  if (v === undefined || v === null) return null;
  const ok =
    typeof v === "object" &&
    typeof v.id === "string" &&
    /^[0-9a-f]{8,64}$/.test(v.id) &&
    typeof v.svg === "string" &&
    v.svg.startsWith("<svg") &&
    typeof v.index === "object" &&
    v.index !== null;
  if (!ok) throw new Error("bad sprite");
  return { id: v.id, svg: v.svg, index: v.index };
}

function parseJob(body) {
  const j = JSON.parse(body);
  const ok =
    j &&
    typeof j.style === "object" &&
    j.style !== null &&
    !Array.isArray(j.style) &&
    Number.isInteger(j.z) &&
    j.z >= 1 &&
    j.z <= 20 &&
    Number.isInteger(j.x) &&
    Number.isInteger(j.y) &&
    j.x % 2 === 0 &&
    j.y % 2 === 0 &&
    j.x >= 0 &&
    j.y >= 0 &&
    j.x < 2 ** j.z &&
    j.y < 2 ** j.z &&
    typeof j.base === "string" &&
    Array.isArray(j.formats) &&
    j.formats.length > 0 &&
    j.formats.every((f) => f in FORMATS);
  if (!ok) throw new Error("bad render request");
  return {
    styleText: JSON.stringify(j.style),
    z: j.z,
    x: j.x,
    y: j.y,
    base: j.base,
    headers: j.headers && typeof j.headers === "object" ? j.headers : {},
    formats: j.formats,
    sprite: spriteOf(j.sprite),
  };
}

function send(res, status, type, body) {
  res.writeHead(status, {
    "content-type": type,
    "content-length": body.length,
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    const body = Buffer.from(
      JSON.stringify({
        ok: true,
        renders: stats.renders,
        failures: stats.failures,
        maps: maps.size,
        uptime: Math.round((Date.now() - stats.started) / 1000),
      }),
    );
    send(res, 200, "application/json", body);
    return;
  }
  if (req.method !== "POST" || req.url !== "/render") {
    send(res, 404, "application/json", Buffer.from('{"error":"not found"}'));
    return;
  }
  let hungUp = false;
  res.on("close", () => {
    hungUp = true;
  });
  const chunks = [];
  let size = 0;
  req.on("data", (c) => {
    size += c.length;
    if (size > MAX_BODY) req.destroy();
    else chunks.push(c);
  });
  req.on("end", async () => {
    let job;
    try {
      job = parseJob(Buffer.concat(chunks).toString("utf8"));
    } catch (err) {
      send(
        res,
        400,
        "application/json",
        Buffer.from(JSON.stringify({ error: String(err.message ?? err) })),
      );
      return;
    }
    if (waiting >= MAX_QUEUE) {
      res.setHeader("retry-after", "2");
      send(res, 503, "application/json", Buffer.from('{"error":"busy"}'));
      return;
    }
    try {
      const out = await enqueue(job, () => hungUp);
      if (out.unauthorized) {
        send(
          res,
          401,
          "application/json",
          Buffer.from('{"error":"source tiles need credentials"}'),
        );
        return;
      }
      stats.renders++;
      send(res, 200, "application/octet-stream", pack(out.items));
    } catch (err) {
      if (err instanceof Abandoned) return;
      stats.failures++;
      console.error(
        `render ${job.z}/${job.x}/${job.y} failed: ${err?.message ?? err}`,
      );
      send(
        res,
        500,
        "application/json",
        Buffer.from(JSON.stringify({ error: "render failed" })),
      );
    }
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`render server on 127.0.0.1:${PORT}`);
});

for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    server.close();
    for (const m of maps.values()) m.release();
    process.exit(0);
  });
}
