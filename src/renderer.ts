/**
 * Client of the render container (container/server.mjs). One call draws a
 * metatile and returns its four tiles in each format asked for.
 */

import type { TileCoord } from "./tilemath.js";

export type TileFormat = "rgb565z" | "jpeg";
export const FORMAT_CODES: Record<number, TileFormat> = {
  0: "rgb565z",
  1: "jpeg",
};

export interface RenderedTile {
  /** 0..3, row by row within the metatile. */
  index: number;
  format: TileFormat;
  data: Buffer;
}

export interface RenderRequest {
  style: Record<string, unknown>;
  meta: TileCoord;
  formats: TileFormat[];
  /** Server the style's relative tile URLs resolve against. */
  base: string;
  /** Credentials passed on to the source tile requests. */
  headers: Record<string, string>;
  /** The symbol sheet the style's `sprite` names, as SVG. */
  sprite: { id: string; svg: string; index: Record<string, unknown> };
}

export class RenderError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Parses the render server's packed reply. Throws on any malformation. */
export function unpack(buf: Buffer): RenderedTile[] {
  if (buf.length < 1) throw new Error("empty render reply");
  const count = buf.readUInt8(0);
  const out: RenderedTile[] = [];
  let at = 1;
  for (let i = 0; i < count; i++) {
    if (at + 6 > buf.length) throw new Error("truncated render reply");
    const index = buf.readUInt8(at);
    const format = FORMAT_CODES[buf.readUInt8(at + 1)];
    const len = buf.readUInt32BE(at + 2);
    at += 6;
    if (format === undefined || index > 3 || at + len > buf.length) {
      throw new Error("malformed render reply");
    }
    out.push({ index, format, data: buf.subarray(at, at + len) });
    at += len;
  }
  if (at !== buf.length) throw new Error("trailing bytes in render reply");
  return out;
}

export async function renderMetatile(
  port: number,
  req: RenderRequest,
  timeoutMs = 60_000,
): Promise<RenderedTile[]> {
  const res = await fetch(`http://127.0.0.1:${port}/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      style: req.style,
      z: req.meta.z,
      x: req.meta.x,
      y: req.meta.y,
      formats: req.formats,
      base: req.base,
      headers: req.headers,
      sprite: req.sprite,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new RenderError(`renderer answered HTTP ${res.status}`, res.status);
  }
  return unpack(Buffer.from(await res.arrayBuffer()));
}
