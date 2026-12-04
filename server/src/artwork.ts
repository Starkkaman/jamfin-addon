// Artwork proxy: GET /art/<itemId>/<type>?w=<width>&tag=<image tag>. Fetches Jellyfin images with the requesting
// HA user's token (or the guest's) so the browser never sees a token or the Jellyfin URL. Two cache levels: an
// in-memory LRU (bytes-capped) and a size-capped disk cache in /data/cache. Widths are bucketed so the cache holds a
// bounded number of variants. Tagged images are immutable (a new tag = a new URL); untagged ones live for an hour.
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { log } from './log.js';

export const IMAGE_TYPES = ['Primary', 'Backdrop', 'Thumb', 'Logo', 'Banner', 'Art', 'Disc'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export interface ArtRequest {
  itemId: string;
  type: ImageType;
  /** Bucketed width in px. */
  width: number;
  /** Jellyfin image tag ('' = untagged). */
  tag: string;
}

export interface ArtImage {
  body: Buffer;
  contentType: string;
}

export interface ArtResult extends ArtImage {
  source: 'memory' | 'disk' | 'origin';
  key: string;
  immutable: boolean;
}

/** Who fetches from Jellyfin on a cache miss (opaque here; carries the user's token server-side only). */
export interface ArtCredential {
  token: string;
  haUserId: string;
  deviceName: string;
}

export interface ArtworkOptions {
  cacheDir: string;
  fetchImage(req: ArtRequest, cred: ArtCredential): Promise<ArtImage>;
  /** Disk cache cap (default 256 MB); trimmed to 80 % when exceeded. */
  maxDiskBytes?: number;
  /** Memory LRU cap (default 32 MB). */
  maxMemoryBytes?: number;
  /** Untagged images are refetched after this long (default 1 h). */
  untaggedTtlMs?: number;
  now?: () => number;
}

const ITEM_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const TAG_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const MIN_WIDTH = 80;
export const MAX_WIDTH = 1920;
const WIDTH_STEP = 80;
export const DEFAULT_WIDTH = 480;

/** Width → bucket (multiples of 80 between 80 and 1920, rounded up). */
export function bucketWidth(w: number): number {
  if (!Number.isFinite(w)) return DEFAULT_WIDTH;
  const clamped = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));
  return Math.min(MAX_WIDTH, Math.ceil(clamped / WIDTH_STEP) * WIDTH_STEP);
}

/** Parse `/art/<itemId>/<type>` + query; null for anything else (→ 404). */
export function parseArtRequest(pathname: string, search: URLSearchParams): ArtRequest | null {
  const m = /^\/art\/([^/]+)\/([^/]+)$/.exec(pathname);
  if (!m) return null;
  const itemId = m[1]!;
  const type = IMAGE_TYPES.find((t) => t.toLowerCase() === m[2]!.toLowerCase());
  if (!ITEM_ID_RE.test(itemId) || !type) return null;
  const tag = search.get('tag') ?? '';
  if (tag && !TAG_RE.test(tag)) return null;
  const w = search.get('w');
  return { itemId, type, width: bucketWidth(w === null ? DEFAULT_WIDTH : Number(w)), tag };
}

export function artKey(r: ArtRequest): string {
  return `${r.itemId}_${r.type}_${r.width}_${r.tag || 'untagged'}`;
}

function sniff(body: Buffer): string {
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body[0] === 0xff && body[1] === 0xd8) return 'image/jpeg';
  if (body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (body.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  return 'application/octet-stream';
}

interface MemEntry {
  image: ArtImage;
  at: number;
}

export class Artwork {
  private mem = new Map<string, MemEntry>();
  private memBytes = 0;
  private inflight = new Map<string, Promise<ArtResult>>();
  private diskBytes = -1; // unknown until the first scan
  private trimming: Promise<void> | null = null;
  readonly stats = { memory: 0, disk: 0, origin: 0 };

  constructor(private opts: ArtworkOptions) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private fresh(r: ArtRequest, at: number): boolean {
    return Boolean(r.tag) || this.now() - at < (this.opts.untaggedTtlMs ?? 3_600_000);
  }

  private remember(key: string, image: ArtImage) {
    const old = this.mem.get(key);
    if (old) {
      this.memBytes -= old.image.body.length;
      this.mem.delete(key);
    }
    const max = this.opts.maxMemoryBytes ?? 32 * 1024 * 1024;
    if (image.body.length > max) return;
    this.mem.set(key, { image, at: this.now() });
    this.memBytes += image.body.length;
    for (const [k, e] of this.mem) {
      if (this.memBytes <= max) break;
      this.mem.delete(k);
      this.memBytes -= e.image.body.length;
    }
  }

  private file(key: string) {
    return path.join(this.opts.cacheDir, `${key}.img`);
  }

  /** The image for a request: memory, then disk, then Jellyfin as `cred` (concurrent misses share one fetch). */
  get(r: ArtRequest, cred: ArtCredential): Promise<ArtResult> {
    const key = artKey(r);
    const immutable = Boolean(r.tag);
    const hit = this.mem.get(key);
    if (hit && this.fresh(r, hit.at)) {
      // LRU: move to the end.
      this.mem.delete(key);
      this.mem.set(key, hit);
      this.stats.memory++;
      return Promise.resolve({ ...hit.image, source: 'memory', key, immutable });
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const p = this.load(r, key, cred).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async load(r: ArtRequest, key: string, cred: ArtCredential): Promise<ArtResult> {
    const immutable = Boolean(r.tag);
    const file = this.file(key);
    try {
      const st = await stat(file);
      if (this.fresh(r, st.mtimeMs)) {
        const body = await readFile(file);
        const image = { body, contentType: sniff(body) };
        this.remember(key, image);
        if (immutable) void utimes(file, new Date(), new Date()).catch(() => undefined); // keep recently used files
        this.stats.disk++;
        return { ...image, source: 'disk', key, immutable };
      }
    } catch {
      // not cached
    }
    const fetched = await this.opts.fetchImage(r, cred);
    const image = { body: fetched.body, contentType: fetched.contentType.startsWith('image/') ? fetched.contentType : sniff(fetched.body) };
    this.stats.origin++;
    this.remember(key, image);
    void this.persist(file, image.body).catch((err: Error) => log.warn(`artwork cache write failed: ${err.message}`));
    return { ...image, source: 'origin', key, immutable };
  }

  private async persist(file: string, body: Buffer) {
    await mkdir(this.opts.cacheDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, body, { mode: 0o600 });
    await rename(tmp, file);
    if (this.diskBytes < 0) await this.scan();
    else this.diskBytes += body.length;
    if (this.diskBytes > (this.opts.maxDiskBytes ?? 256 * 1024 * 1024)) await this.trim();
  }

  private async entries(): Promise<{ file: string; size: number; mtime: number }[]> {
    let names: string[] = [];
    try {
      names = await readdir(this.opts.cacheDir);
    } catch {
      return [];
    }
    const out: { file: string; size: number; mtime: number }[] = [];
    for (const n of names) {
      if (!n.endsWith('.img')) continue;
      const file = path.join(this.opts.cacheDir, n);
      try {
        const st = await stat(file);
        out.push({ file, size: st.size, mtime: st.mtimeMs });
      } catch {
        // vanished
      }
    }
    return out;
  }

  private async scan() {
    this.diskBytes = (await this.entries()).reduce((a, e) => a + e.size, 0);
  }

  /** Drop the least recently used files until the cache is at 80 % of its cap. */
  trim(): Promise<void> {
    if (!this.trimming) {
      this.trimming = (async () => {
        const max = this.opts.maxDiskBytes ?? 256 * 1024 * 1024;
        const list = (await this.entries()).sort((a, b) => a.mtime - b.mtime);
        let total = list.reduce((a, e) => a + e.size, 0);
        for (const e of list) {
          if (total <= max * 0.8) break;
          await unlink(e.file).catch(() => undefined);
          total -= e.size;
        }
        this.diskBytes = total;
      })().finally(() => {
        this.trimming = null;
      });
    }
    return this.trimming;
  }

  /** Disk cache size in bytes (scans if unknown). */
  async diskUsage(): Promise<number> {
    await this.scan();
    return this.diskBytes;
  }
}
