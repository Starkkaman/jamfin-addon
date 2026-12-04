import { readdir, rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Artwork, bucketWidth, parseArtRequest, type ArtRequest } from '../src/artwork.js';
import { ingressRequest } from '../../test/fake-ha/src/ingress.js';
import { ADA, CLEO, link, startStack, tempDir, type Stack } from './helpers.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const cred = { token: 't', haUserId: 'u', deviceName: 'U' };

describe('artwork parsing', () => {
  it('parses and buckets', () => {
    expect(parseArtRequest('/art/abc123/primary', new URLSearchParams('w=300&tag=t1'))).toEqual({ itemId: 'abc123', type: 'Primary', width: 320, tag: 't1' });
    expect(parseArtRequest('/art/abc/Nope', new URLSearchParams())).toBeNull();
    expect(parseArtRequest('/art/a.b/Primary', new URLSearchParams())).toBeNull();
    expect(parseArtRequest('/art/abc/Primary', new URLSearchParams('tag=../x'))).toBeNull();
    expect(bucketWidth(5)).toBe(80);
    expect(bucketWidth(99999)).toBe(1920);
    expect(bucketWidth(NaN)).toBe(480);
  });
});

describe('artwork cache', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const r = (id: string, tag = 'tag1'): ArtRequest => ({ itemId: id, type: 'Primary', width: 320, tag });

  it('origin → memory → disk (new instance), one fetch for concurrent misses', async () => {
    dir = await tempDir();
    let fetches = 0;
    const fetchImage = async () => {
      fetches++;
      await new Promise((res) => setTimeout(res, 20));
      return { body: PNG, contentType: 'image/png' };
    };
    const a = new Artwork({ cacheDir: dir, fetchImage });
    const [x, y] = await Promise.all([a.get(r('i1'), cred), a.get(r('i1'), cred)]);
    expect(x.source).toBe('origin');
    expect(y.source).toBe('origin');
    expect(fetches).toBe(1);
    expect((await a.get(r('i1'), cred)).source).toBe('memory');
    await new Promise((res) => setTimeout(res, 50)); // disk write is in the background
    const b = new Artwork({ cacheDir: dir, fetchImage });
    const z = await b.get(r('i1'), cred);
    expect(z.source).toBe('disk');
    expect(z.contentType).toBe('image/png');
    expect(z.body.equals(PNG)).toBe(true);
    expect(fetches).toBe(1);
  });

  it('memory LRU is byte-capped; untagged entries expire', async () => {
    dir = await tempDir();
    let offset = 0;
    let fetches = 0;
    const a = new Artwork({
      cacheDir: dir,
      maxMemoryBytes: PNG.length * 2,
      now: () => Date.now() + offset,
      untaggedTtlMs: 1000,
      fetchImage: async () => (fetches++, { body: PNG, contentType: 'image/png' }),
    });
    await a.get(r('a'), cred);
    await a.get(r('b'), cred);
    await a.get(r('c'), cred); // evicts a from memory
    expect((await a.get(r('c'), cred)).source).toBe('memory');
    expect((await a.get(r('a'), cred)).source).not.toBe('memory');
    await a.get(r('u', ''), cred);
    expect((await a.get(r('u', ''), cred)).source).toBe('memory');
    offset = 5000;
    await new Promise((res) => setTimeout(res, 30));
    const before = fetches;
    expect((await a.get(r('u', ''), cred)).source).toBe('origin');
    expect(fetches).toBe(before + 1);
  });

  it('disk cache is size-capped (oldest files go first)', async () => {
    dir = await tempDir();
    const big = Buffer.concat([PNG, Buffer.alloc(1000)]);
    const a = new Artwork({ cacheDir: dir, maxDiskBytes: 3500, fetchImage: async () => ({ body: big, contentType: 'image/png' }) });
    for (const id of ['d1', 'd2', 'd3']) {
      await a.get(r(id), cred);
      await new Promise((res) => setTimeout(res, 30));
      await utimes(path.join(dir, `${id}_Primary_320_tag1.img`), new Date(), new Date(Date.now() - (10 - Number(id[1])) * 1000)).catch(() => undefined);
    }
    await a.get(r('d4'), cred);
    await new Promise((res) => setTimeout(res, 50));
    await a.trim();
    const files = (await readdir(dir)).filter((f) => f.endsWith('.img'));
    expect(await a.diskUsage()).toBeLessThanOrEqual(3500 * 0.8);
    expect(files.some((f) => f.startsWith('d1_'))).toBe(false);
    expect(files.some((f) => f.startsWith('d4_'))).toBe(true);
  });
});

describe('artwork proxy end to end', () => {
  let s: Stack;
  let token = '';
  let itemId = '';
  let tag = '';
  beforeAll(async () => {
    s = await startStack();
    token = await link(s, ADA.id, 'Ada');
    const film = [...s.jf.library.items.values()].find((i) => i.Type === 'Movie')!;
    itemId = film.Id;
    tag = film.ImageTags.Primary!;
  });
  afterAll(() => s.close());

  it('proxies with the user token, caches, sends cache headers, no token to the browser', async () => {
    const before = s.jf.imageRequests.length;
    const first = await ingressRequest(s.url(`/art/${itemId}/Primary?w=200&tag=${tag}`), { user: ADA });
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(first.headers['x-cache']).toBe('origin');
    const sent = s.jf.requests.filter((q) => q.path.includes('/Images/')).at(-1)!;
    expect(sent.auth.Token).toBe(token);
    expect(sent.auth.Device).toBe('Ada');
    expect(sent.query.fillWidth).toBe('240');
    const second = await ingressRequest(s.url(`/art/${itemId}/Primary?w=230&tag=${tag}`), { user: ADA });
    expect(second.headers['x-cache']).toBe('memory');
    expect(s.jf.imageRequests.length).toBe(before + 1);
    const etag = String(first.headers.etag);
    const cached = await ingressRequest(s.url(`/art/${itemId}/Primary?w=200&tag=${tag}`), { user: ADA, headers: { 'if-none-match': etag } });
    expect(cached.status).toBe(304);
    for (const res of [first, second, cached]) {
      expect(JSON.stringify(res.headers)).not.toContain(token);
      expect(res.body.toString('latin1')).not.toContain(token);
    }
  });

  it('unlinked users without a guest get 401; bad paths 404', async () => {
    expect((await ingressRequest(s.url(`/art/${itemId}/Primary`), { user: CLEO })).status).toBe(401);
    expect((await ingressRequest(s.url(`/art/${itemId}/Bogus`), { user: ADA })).status).toBe(404);
    expect((await ingressRequest(s.url(`/art/${'0'.repeat(32)}/Primary`), { user: ADA })).status).toBe(404);
  });
});
