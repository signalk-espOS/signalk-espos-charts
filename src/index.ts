/**
 * signalk-espos-charts: chart tiles and AIS targets for espOS panels.
 *
 * A panel cannot draw vector charts itself. This plugin has the boat's
 * charts drawn by MapLibre Native in a managed container and serves them as
 * small 256 px RGB565 tiles the panel only has to inflate and paste. It also
 * serves the AIS targets around the boat with their CPA and TCPA, so a
 * panel draws them without following every vessel's deltas itself.
 */

import { join } from "node:path";
import type { Plugin, ServerAPI } from "@signalk/server-api";
import { errMsg, type RouterLike } from "signalk-container-helper";
import { DiskCache } from "./cache.js";
import { getStatus } from "./loopback.js";
import { toChartList } from "./charts.js";
import {
  applyDefaults,
  PLUGIN_ID,
  PLUGIN_NAME,
  SettingsSchema,
  type ChartsSettings,
} from "./config.js";
import { renderMetatile, type TileFormat } from "./renderer.js";
import { ServiceRunner } from "./service.js";
import { buildTargets, parseTargetsQuery } from "./targets.js";
import { isTheme, parseTile, THEMES } from "./tilemath.js";
import { TileService } from "./tiles.js";

const NM = 1852;
const FORMATS: readonly TileFormat[] = ["rgb565z", "jpeg"];
const CONTENT_TYPES: Record<TileFormat, string> = {
  rgb565z: "application/octet-stream",
  jpeg: "image/jpeg",
};

interface RequestLike {
  params?: Record<string, string>;
  query?: unknown;
  headers?: Record<string, string | string[] | undefined>;
  protocol?: string;
  socket?: { localPort?: number };
}

interface ResponseLike {
  status(code: number): ResponseLike;
  json(body: unknown): unknown;
  set(field: string, value: string): ResponseLike;
  send(body: Buffer): unknown;
  end(): unknown;
}

type Handler = (req: RequestLike, res: ResponseLike) => unknown;

interface PluginRouter {
  get(path: string, handler: Handler): unknown;
  post(path: string, handler: Handler): unknown;
  access?(level: "readonly" | "readwrite"): PluginRouter;
}

function header(req: RequestLike, name: string): string {
  const v = req.headers?.[name];
  return typeof v === "string" ? v : Array.isArray(v) ? (v[0] ?? "") : "";
}

/** The caller's own credentials, so the renderer reads charts as them. */
function credentials(req: RequestLike): Record<string, string> {
  const out: Record<string, string> = {};
  const auth = header(req, "authorization");
  const cookie = header(req, "cookie");
  if (auth !== "") out.authorization = auth;
  if (cookie !== "") out.cookie = cookie;
  return out;
}

export default function createPlugin(app: ServerAPI): Plugin {
  let settings: ChartsSettings = applyDefaults({});
  let lastConfig: Record<string, unknown> = {};
  let runner: ServiceRunner | undefined;
  let tiles: TileService | undefined;
  let cache: DiskCache | undefined;
  let base = "http://127.0.0.1:3000";
  const serverBase = (): string => settings.advanced.serverUrl.trim() || base;

  const getRunner = (): ServiceRunner => {
    runner ??= new ServiceRunner(app);
    return runner;
  };

  const getTiles = (): TileService => {
    cache ??= new DiskCache(
      join(app.getDataDirPath(), "tiles"),
      settings.cacheMb * 1024 * 1024,
    );
    tiles ??= new TileService({
      listCharts: async () =>
        toChartList(await app.resourcesApi.listResources("charts", {})),
      render: (req) => renderMetatile(getRunner().renderPort, req),
      base: () => serverBase(),
      cache,
      canRead: async (charts, headers) => {
        const first = charts[0];
        if (first === undefined) return false;
        const z = String(first.minzoom);
        const url = new URL(
          first.url.replace("{z}", z).replace("{x}", "0").replace("{y}", "0"),
          serverBase(),
        );
        const status = await getStatus(url, headers, 5_000);
        return status !== 401 && status !== 403;
      },
      ready: () => getRunner().isReady,
    });
    return tiles;
  };

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: PLUGIN_NAME,
    description:
      "Chart tiles and AIS targets for espOS panels, drawn from the " +
      "server's charts by a managed MapLibre Native container.",

    schema: () => SettingsSchema as unknown as object,

    start(config: object) {
      lastConfig = (config ?? {}) as Record<string, unknown>;
      settings = applyDefaults(lastConfig);
      getTiles();
      cache?.setBudget(settings.cacheMb * 1024 * 1024);
      void cache?.load().catch((err: unknown) => {
        app.error(`tile cache could not be read: ${errMsg(err)}`);
      });
      getRunner().start(settings);
    },

    async stop() {
      await runner?.stop();
    },

    registerWithRouter(router: unknown) {
      const r = getRunner();
      const pluginRouter = router as PluginRouter;
      const guard =
        (handler: Handler): Handler =>
        (req, res) => {
          if (!r.isRunning) {
            res.status(503).json({ error: `${PLUGIN_ID} is not running` });
            return;
          }
          return handler(req, res);
        };

      const guardedRouter: RouterLike = {
        get: (path, handler) =>
          pluginRouter.get(path, guard(handler as Handler)),
        post: (path, handler) =>
          pluginRouter.post(path, guard(handler as Handler)),
      };
      r.container.registerUpdateRoutes(guardedRouter, {
        onApplied: (requestedTag) => {
          lastConfig = { ...lastConfig, imageTag: requestedTag };
          app.savePluginOptions(lastConfig, (err) => {
            if (err) app.error(`could not save the image tag: ${errMsg(err)}`);
          });
          r.onUpdateApplied();
        },
      });

      // Servers before 2.31 have no access(); there these stay admin-only.
      const readonly =
        typeof pluginRouter.access === "function"
          ? pluginRouter.access("readonly")
          : pluginRouter;

      readonly.get(
        "/api/status",
        guard(async (_req, res) => {
          try {
            res.json({
              ...(await r.report()),
              cache: { bytes: cache?.bytes ?? 0, tiles: cache?.count ?? 0 },
            });
          } catch (err) {
            res.status(500).json({ error: errMsg(err) });
          }
        }),
      );

      readonly.get(
        "/charts",
        guard(async (_req, res) => {
          try {
            const list = await getTiles().chartList();
            res.json({
              tileSize: 256,
              themes: THEMES,
              formats: FORMATS,
              tiles: `/plugins/${PLUGIN_ID}/tiles/{chart}/{theme}/{z}/{x}/{y}`,
              charts: list.map((c) => ({
                id: c.id,
                name: c.name,
                kind: c.kind,
                minzoom: c.minzoom,
                maxzoom: c.maxzoom,
                bounds: c.bounds ?? null,
                attribution: c.attribution ?? null,
              })),
            });
          } catch (err) {
            res.status(500).json({ error: errMsg(err) });
          }
        }),
      );

      // Binary tile: 256 x 256 RGB565 little endian, zlib-deflated
      // (rgb565z, the default), or a JPEG with ?fmt=jpeg.
      readonly.get(
        "/tiles/:chart/:theme/:z/:x/:y",
        guard(async (req, res) => {
          const p = req.params ?? {};
          const tile = parseTile(p.z, p.x, p.y);
          const chart = p.chart ?? "";
          const q = (req.query ?? {}) as Record<string, unknown>;
          const format = (q.fmt ?? "rgb565z") as TileFormat;
          if (
            tile === null ||
            !isTheme(p.theme) ||
            !FORMATS.includes(format) ||
            chart.length === 0 ||
            chart.length > 128
          ) {
            res.status(400).json({ error: "bad tile request" });
            return;
          }
          if (req.socket?.localPort !== undefined) {
            base = `${req.protocol === "https" ? "https" : "http"}://127.0.0.1:${req.socket.localPort}`;
          }
          try {
            const out = await getTiles().tile(
              chart,
              p.theme,
              tile,
              format,
              credentials(req),
            );
            if (out.kind === "no-chart") {
              res.status(404).json({ error: `no chart ${chart}` });
              return;
            }
            if (out.kind === "out-of-range") {
              res.status(404).json({ error: "zoom outside the charts" });
              return;
            }
            if (out.kind === "not-ready") {
              res.set("Retry-After", "5");
              res
                .status(503)
                .json({ error: "the chart renderer is busy or starting" });
              return;
            }
            if (out.kind === "unauthorized") {
              res
                .status(401)
                .json({ error: "the charts need a signed-in user" });
              return;
            }
            res.set("ETag", out.etag);
            res.set("Cache-Control", "private, max-age=86400");
            res.set(
              "X-Tile-Format",
              format === "rgb565z" ? "rgb565le-zlib" : "jpeg",
            );
            if (header(req, "if-none-match") === out.etag) {
              res.status(304).end();
              return;
            }
            res.set("Content-Type", CONTENT_TYPES[format]);
            res.status(200).send(out.data);
          } catch (err) {
            app.debug(
              `tile ${chart}/${p.theme}/${p.z}/${p.x}/${p.y}: ${errMsg(err)}`,
            );
            res.status(502).json({ error: "the renderer failed" });
          }
        }),
      );

      // AIS targets around the boat. ?range=<m> (default the setting, at
      // most 50 nm), ?limit=<n> (at most 100).
      readonly.get(
        "/targets",
        guard((req, res) => {
          try {
            const q = parseTargetsQuery(req.query);
            res.set("Cache-Control", "no-store");
            res.json(
              buildTargets(app.getPath("vessels"), app.selfId, {
                rangeM: q.rangeM ?? settings.aisRangeNm * NM,
                limit: q.limit,
                now: Date.now(),
                limits: {
                  warnCpa: settings.cpaWarnNm * NM,
                  warnTcpa: settings.tcpaWarnMin * 60,
                  alarmCpa: settings.cpaAlarmNm * NM,
                  alarmTcpa: settings.tcpaAlarmMin * 60,
                },
              }),
            );
          } catch (err) {
            res.status(500).json({ error: errMsg(err) });
          }
        }),
      );
    },
  };

  return plugin;
}
