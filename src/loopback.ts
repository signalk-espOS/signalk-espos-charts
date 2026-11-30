/**
 * A GET against this Signal K server over loopback. With TLS on, the
 * server's certificate names its public host (or is self-signed), never
 * 127.0.0.1, so verification is skipped for loopback hosts only.
 */

import http from "node:http";
import https from "node:https";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function isLoopback(url: URL): boolean {
  return LOOPBACK.has(url.hostname);
}

/** The status of a GET, its body discarded. */
export function getStatus(
  url: URL,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<number> {
  const mod = url.protocol === "https:" ? https : http;
  const options: https.RequestOptions = { method: "GET", headers };
  if (url.protocol === "https:" && isLoopback(url)) {
    options.rejectUnauthorized = false;
  }
  return new Promise((resolve, reject) => {
    const req = mod.request(url, options, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end();
  });
}
