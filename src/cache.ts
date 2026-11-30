/**
 * Rendered tiles on disk, under a byte budget. The least recently used
 * tiles go first when the budget is exceeded. The index lives in memory
 * (a Map in use order); the files themselves are the cache, so a restart
 * rebuilds the index from the directory.
 */

import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

interface Entry {
  size: number;
}

export class DiskCache {
  private readonly index = new Map<string, Entry>();
  private total = 0;
  private tmpSeq = 0;
  private loading: Promise<void> | null = null;

  constructor(
    readonly root: string,
    private budget: number,
  ) {}

  get bytes(): number {
    return this.total;
  }

  get count(): number {
    return this.index.size;
  }

  setBudget(bytes: number): void {
    this.budget = bytes;
  }

  /**
   * Rebuilds the index from disk, oldest modification first, and removes
   * temporary files a crash left behind. get and put wait for it.
   */
  load(): Promise<void> {
    this.loading ??= this.scan().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async scan(): Promise<void> {
    const found: { key: string; size: number; mtime: number }[] = [];
    const walk = async (dir: string): Promise<void> => {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        return;
      }
      for (const name of names) {
        const path = join(dir, name);
        let s;
        try {
          s = await stat(path);
        } catch {
          continue;
        }
        if (s.isDirectory()) await walk(path);
        else if (!s.isFile()) continue;
        else if (name.includes(".tmp")) {
          // This process's own are puts in progress, not crash leftovers.
          if (!name.includes(`.tmp${process.pid}-`)) {
            await rm(path, { force: true });
          }
        } else {
          found.push({
            key: relative(this.root, path).split(sep).join("/"),
            size: s.size,
            mtime: s.mtimeMs,
          });
        }
      }
    };
    await walk(this.root);
    found.sort((a, b) => a.mtime - b.mtime);
    // Tiles put while the walk ran are newer than anything it found and
    // already counted, so they stay at the end and are not counted twice.
    const fresh = new Map<string, Entry>();
    let total = 0;
    for (const f of found) {
      if (this.index.has(f.key)) continue;
      fresh.set(f.key, { size: f.size });
      total += f.size;
    }
    for (const [key, entry] of this.index) {
      fresh.set(key, entry);
      total += entry.size;
    }
    this.index.clear();
    for (const [key, entry] of fresh) this.index.set(key, entry);
    this.total = total;
    await this.evict();
  }

  private pathOf(key: string): string {
    if (key.includes("..") || key.startsWith("/")) {
      throw new Error(`bad cache key ${key}`);
    }
    return join(this.root, ...key.split("/"));
  }

  async get(key: string): Promise<Buffer | null> {
    if (this.loading !== null) await this.loading;
    const entry = this.index.get(key);
    if (entry === undefined) return null;
    try {
      const data = await readFile(this.pathOf(key));
      this.index.delete(key);
      this.index.set(key, entry);
      return data;
    } catch {
      this.index.delete(key);
      this.total -= entry.size;
      return null;
    }
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.pathOf(key);
    if (this.loading !== null) await this.loading;
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp${process.pid}-${this.tmpSeq++}`;
    try {
      await writeFile(tmp, data);
      await rename(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    const old = this.index.get(key);
    if (old !== undefined) {
      this.total -= old.size;
      this.index.delete(key);
    }
    this.index.set(key, { size: data.length });
    this.total += data.length;
    await this.evict();
  }

  /** Down to 90 % of the budget, so eviction does not run on every put. */
  private async evict(): Promise<void> {
    if (this.total <= this.budget) return;
    const target = this.budget * 0.9;
    for (const [key, entry] of this.index) {
      if (this.total <= target) break;
      this.index.delete(key);
      this.total -= entry.size;
      await rm(this.pathOf(key), { force: true });
    }
  }

  /** Drops every tile whose key starts with `prefix` from disk and index. */
  async drop(prefix: string): Promise<void> {
    for (const [key, entry] of [...this.index]) {
      if (!key.startsWith(prefix)) continue;
      this.index.delete(key);
      this.total -= entry.size;
    }
    await rm(this.pathOf(prefix.replace(/\/$/, "")), {
      recursive: true,
      force: true,
    });
  }
}
