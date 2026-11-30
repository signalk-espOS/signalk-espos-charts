/**
 * The render container's lifecycle and health loop.
 *
 *   start → ManagedContainer.start → /health readiness → health loop
 *   stop  → abort the start in flight → container.stop()
 *
 * Host networking rules out the helper's `readiness` option (it needs
 * signalkAccessiblePorts), so readiness is waitForHttpReady against the
 * renderer's loopback /health.
 */

import {
  ManagedContainer,
  errMsg,
  fetchWithTimeout,
  startSafely,
  waitForHttpReady,
  type ContainerState,
} from "signalk-container-helper";
import {
  buildContainerConfig,
  CONTAINER_NAME,
  defaultSettings,
  GITHUB_REPO,
  IMAGE,
  PLUGIN_ID,
  resolveTag,
  type ChartsSettings,
} from "./config.js";

export interface RunnerApp {
  debug(msg: string): void;
  error(msg: string): void;
  setPluginStatus(msg: string): void;
  setPluginError(msg: string): void;
}

export type ServiceStatus = "starting" | "ready" | "stopped" | "error";

export interface RenderHealth {
  ok: boolean;
  renders: number;
  failures: number;
  maps: number;
  uptime: number;
}

export function parseHealth(body: unknown): RenderHealth | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const n = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const renders = n(b.renders);
  const failures = n(b.failures);
  const maps = n(b.maps);
  const uptime = n(b.uptime);
  if (
    b.ok !== true ||
    renders === null ||
    failures === null ||
    maps === null ||
    uptime === null
  ) {
    return null;
  }
  return { ok: true, renders, failures, maps, uptime };
}

export async function fetchHealth(
  port: number,
  timeoutMs: number,
): Promise<RenderHealth> {
  const res = await fetchWithTimeout(`http://127.0.0.1:${port}/health`, {
    timeoutMs,
  });
  if (!res.ok) throw new Error(`renderer health answered HTTP ${res.status}`);
  const parsed = parseHealth(await res.json());
  if (parsed === null) throw new Error("renderer health is malformed");
  return parsed;
}

const READY_MAX_MS = 120_000;
const HEALTH_INTERVAL_MS = 30_000;
const HEALTH_FAILS = 3;

export class ServiceRunner {
  readonly container: ManagedContainer;
  private settings: ChartsSettings = defaultSettings();
  private abort: AbortController | null = null;
  private running = false;
  private status: ServiceStatus = "stopped";
  private timer: NodeJS.Timeout | null = null;
  private fails = 0;
  private lastHealth: RenderHealth | null = null;

  constructor(private readonly app: RunnerApp) {
    this.container = new ManagedContainer({
      app,
      pluginId: PLUGIN_ID,
      name: CONTAINER_NAME,
      image: IMAGE,
      defaultTag: "auto",
      resolveTag,
      buildConfig: (tag) => buildContainerConfig(this.settings, tag),
      updates: {
        versionSource: { githubReleases: GITHUB_REPO, tagPrefix: "v" },
      },
      ensureOptions: {
        healthCheck: () => this.probe(),
        onContainerLog: (line: string) => this.app.debug(`[render] ${line}`),
      },
    });
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** True once the renderer answers; tiles are refused before that. */
  get isReady(): boolean {
    return this.status === "ready";
  }

  get renderPort(): number {
    return this.settings.advanced.renderPort;
  }

  start(settings: ChartsSettings): void {
    this.settings = settings;
    this.running = true;
    this.fails = 0;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    startSafely(this.app, () => this.run(signal));
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort?.abort();
    this.abort = null;
    this.stopLoop();
    this.status = "stopped";
    try {
      await this.container.stop();
    } catch (err) {
      this.app.debug(`container stop failed: ${errMsg(err)}`);
    }
    this.app.setPluginStatus("Stopped");
  }

  async report(): Promise<{
    status: ServiceStatus;
    tag: string;
    containerState: ContainerState;
    health: RenderHealth | null;
  }> {
    return {
      status: this.status,
      tag: this.container.lastStartedTag ?? this.settings.imageTag,
      containerState: await this.container.getState(),
      health: this.lastHealth,
    };
  }

  /** After an image update recreated the container. */
  onUpdateApplied(): void {
    if (!this.running) return;
    this.abort?.abort();
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.stopLoop();
    startSafely(this.app, () => this.gate(signal));
  }

  private async run(signal: AbortSignal): Promise<void> {
    this.status = "starting";
    let tag: string;
    try {
      ({ tag } = await this.container.start(this.settings.imageTag, {
        signal,
      }));
    } catch (err) {
      if (signal.aborted) return;
      // The health loop still runs, so a container that comes up later
      // (a pull that succeeds on retry, a manual start) is picked up.
      this.status = "error";
      this.app.setPluginError(
        `chart renderer could not be started: ${errMsg(err)}`,
      );
      this.startLoop(signal);
      return;
    }
    if (signal.aborted) return;
    this.app.debug(`render container started with ${IMAGE}:${tag}`);
    await this.gate(signal);
  }

  private async gate(signal: AbortSignal): Promise<void> {
    this.status = "starting";
    this.app.setPluginStatus("Starting the chart renderer...");
    const url = `http://127.0.0.1:${this.renderPort}/health`;
    try {
      await waitForHttpReady(url, {
        maxMs: READY_MAX_MS,
        intervalMs: 1_000,
        requestTimeoutMs: 2_000,
        signal,
      });
    } catch (err) {
      if (signal.aborted) return;
      this.status = "error";
      this.app.setPluginError(
        `chart renderer did not answer on ${url}: ${errMsg(err)}; still trying`,
      );
      this.startLoop(signal);
      return;
    }
    if (signal.aborted) return;
    this.status = "ready";
    this.app.setPluginStatus("Ready: serving chart tiles and AIS targets");
    this.startLoop(signal);
  }

  private startLoop(signal: AbortSignal): void {
    this.stopLoop();
    this.timer = setInterval(() => void this.tick(signal), HEALTH_INTERVAL_MS);
    this.timer.unref?.();
  }

  private stopLoop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    try {
      this.lastHealth = await fetchHealth(this.renderPort, 3_000);
      if (signal.aborted) return;
      this.fails = 0;
      if (this.status !== "ready") {
        this.status = "ready";
        this.app.setPluginStatus("Ready: serving chart tiles and AIS targets");
      }
    } catch (err) {
      if (signal.aborted) return;
      this.fails++;
      if (this.fails >= HEALTH_FAILS && this.status !== "error") {
        this.status = "error";
        this.app.setPluginError(
          `chart renderer stopped answering: ${errMsg(err)}`,
        );
      }
    }
  }

  private async probe(): Promise<boolean> {
    try {
      await fetchHealth(this.renderPort, 3_000);
      return true;
    } catch {
      return false;
    }
  }
}
