// HTTP layer of the library API: /api/library/* (JSON) and /api/trailer/<id> (local trailer stream with Range).
// The trailer is fetched from Jellyfin with the user's token in the Authorization header (never in a URL) and
// streamed through; only whitelisted headers go back to the browser.
import type http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { authHeader, JellyfinError, type JfItem } from './jellyfin.js';
import { ID_RE, Library, LibraryError, type LibraryContext, type LibraryUser } from './library.js';
import type { JfMediaStream } from './library-media.js';
import { log } from './log.js';

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

/** Error → status + `{error}` (never the Jellyfin URL or token: JellyfinError messages carry neither). */
export function errorResponse(err: unknown): { status: number; body: { error: string; detail?: string } } {
  if (err instanceof LibraryError) return { status: err.status, body: { error: err.code, ...(err.status === 400 && err.message !== err.code ? { detail: err.message } : {}) } };
  if (err instanceof JellyfinError) {
    switch (err.kind) {
      case 'not_found':
        return { status: 404, body: { error: 'not_found' } };
      case 'unauthorized':
        return { status: 401, body: { error: 'jellyfin_unauthorized' } };
      case 'forbidden':
        return { status: 403, body: { error: 'forbidden' } };
      case 'no_server':
        return { status: 503, body: { error: 'no_server' } };
      case 'timeout':
        return { status: 504, body: { error: 'timeout' } };
      default:
        return { status: 502, body: { error: 'upstream' } };
    }
  }
  return { status: 500, body: { error: 'error' } };
}

function sendError(res: http.ServerResponse, route: string, err: unknown) {
  const { status, body } = errorResponse(err);
  if (status >= 500) log.warn(`${route}: ${(err as Error).message}`);
  else log.debug(`${route}: ${(err as Error).message}`);
  if (!res.headersSent) json(res, status, body);
  else res.destroy();
}

async function readJsonBody(req: http.IncomingMessage, max = 4096): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > max) throw new LibraryError(413, 'too_large');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new LibraryError(400, 'bad_request', 'invalid JSON');
  }
}

// --- trailers ----------------------------------------------------------------------------------------------------

const BROWSER_CONTAINERS = new Set(['mp4', 'm4v', 'webm']);
const BROWSER_VIDEO_CODECS = new Set(['h264', 'avc', 'vp8', 'vp9', 'av1']);

/** Progressive mp4 transcode parameters (H.264 / AAC stereo, ≤ 1080p). */
export const TRANSCODE_PARAMS = {
  videoCodec: 'h264',
  audioCodec: 'aac',
  maxWidth: '1920',
  maxHeight: '1080',
  videoBitRate: '8000000',
  audioBitRate: '192000',
  maxAudioChannels: '2',
  static: 'false',
};

/** Can a browser play this trailer file as it is? (mp4 / webm with a browser video codec.) */
export function browserPlayable(it: JfItem): boolean {
  const source = (it.MediaSources as { Container?: string; MediaStreams?: JfMediaStream[] }[] | undefined)?.[0];
  const containers = String(source?.Container ?? it.Container ?? '')
    .toLowerCase()
    .split(',')
    .map((c) => c.trim());
  if (!containers.some((c) => BROWSER_CONTAINERS.has(c))) return false;
  const streams = source?.MediaStreams ?? (it.MediaStreams as JfMediaStream[] | undefined) ?? [];
  const video = streams.find((s) => s.Type === 'Video');
  return !video?.Codec || BROWSER_VIDEO_CODECS.has(video.Codec.toLowerCase());
}

function isTrailer(it: JfItem): boolean {
  return it.Type === 'Trailer' || it.ExtraType === 'Trailer';
}

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];
const RANGE_RE = /^bytes=\d*-\d*(,\s*\d*-\d*)*$/;

export class TrailerProxy {
  /** trailer id → { transcode, at }: what the file needs (an item property, so shared by all users). */
  private decisions = new Map<string, { transcode: boolean; at: number }>();

  constructor(private opts: { ttlMs?: number; headerTimeoutMs?: number; now?: () => number } = {}) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private async needsTranscode(ctx: LibraryContext, id: string): Promise<boolean> {
    const hit = this.decisions.get(id);
    if (hit && this.now() - hit.at < (this.opts.ttlMs ?? 10 * 60_000)) return hit.transcode;
    const it = await ctx.session.item(ctx.userId, id);
    if (!isTrailer(it)) throw new LibraryError(404, 'not_found');
    const transcode = !browserPlayable(it);
    if (this.decisions.size > 500) this.decisions.clear();
    this.decisions.set(id, { transcode, at: this.now() });
    return transcode;
  }

  async serve(req: http.IncomingMessage, res: http.ServerResponse, ctx: LibraryContext, id: string): Promise<void> {
    if (!ID_RE.test(id)) throw new LibraryError(404, 'not_found');
    const transcode = await this.needsTranscode(ctx, id);
    const q = new URLSearchParams(transcode ? { ...TRANSCODE_PARAMS, mediaSourceId: id } : { static: 'true', mediaSourceId: id });
    const path = `/Videos/${encodeURIComponent(id)}/${transcode ? 'stream.mp4' : 'stream'}?${q.toString()}`;
    const headers: Record<string, string> = { Authorization: authHeader(ctx.session.identity), Accept: '*/*' };
    const range = String(req.headers.range ?? '');
    // A progressive transcode has no stable byte offsets: Range only for the static file.
    if (!transcode && RANGE_RE.test(range)) {
      headers.Range = range;
      const ifRange = req.headers['if-range'];
      if (typeof ifRange === 'string' && ifRange.length < 200) headers['If-Range'] = ifRange;
    }

    const ctrl = new AbortController();
    const onClose = () => ctrl.abort();
    res.on('close', onClose);
    const timer = setTimeout(() => ctrl.abort(), this.opts.headerTimeoutMs ?? 15_000);
    let up: Response;
    try {
      up = await fetch(ctx.session.base + path, { headers, signal: ctrl.signal });
    } catch (err) {
      res.off('close', onClose);
      if (res.destroyed || res.writableEnded) return;
      throw ctrl.signal.aborted ? new JellyfinError('timeout', `trailer ${id} timed out`) : new JellyfinError('network', `trailer ${id}: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    if (up.status === 416) {
      await up.body?.cancel().catch(() => undefined);
      const cr = up.headers.get('content-range');
      res.writeHead(416, cr ? { 'content-range': cr } : {}).end();
      return;
    }
    if (!up.ok) {
      await up.body?.cancel().catch(() => undefined);
      throw new JellyfinError(up.status === 404 ? 'not_found' : up.status === 401 ? 'unauthorized' : up.status === 403 ? 'forbidden' : 'http', `trailer ${id} → HTTP ${up.status}`, up.status);
    }
    const out: Record<string, string> = { 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff' };
    for (const h of PASS_HEADERS) {
      const v = up.headers.get(h);
      if (v) out[h] = v;
    }
    out['content-type'] ??= transcode ? 'video/mp4' : 'application/octet-stream';
    res.writeHead(up.status, out);
    if (req.method === 'HEAD' || !up.body) {
      ctrl.abort();
      res.end();
      return;
    }
    try {
      await pipeline(Readable.fromWeb(up.body as import('node:stream/web').ReadableStream), res);
    } catch (err) {
      // The browser seeking away closes the connection mid-stream: normal for video.
      if (!ctrl.signal.aborted) log.debug(`trailer ${id}: ${(err as Error).message}`);
    } finally {
      res.off('close', onClose);
    }
  }
}

// --- routes ------------------------------------------------------------------------------------------------------

const ITEM_RE = /^\/api\/library\/item\/([^/]+)$/;
const PLAYED_RE = /^\/api\/library\/item\/([^/]+)\/played$/;
const TRAILER_RE = /^\/api\/trailer\/([^/]+)$/;

const segment = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return '';
  }
};

/** True when the route belongs here (/api/library/* or /api/trailer/*). */
export function isLibraryRoute(route: string): boolean {
  return route.startsWith('/api/library/') || route.startsWith('/api/trailer/');
}

/** Serve a library route for an identified HA user. */
export async function handleLibrary(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: string,
  user: LibraryUser,
  deps: { library: Library; trailers: TrailerProxy },
): Promise<void> {
  const method = req.method ?? 'GET';
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams;
  const { library } = deps;
  const get = method === 'GET' || method === 'HEAD';
  let m: RegExpExecArray | null;
  try {
    const known = ['/api/library/views', '/api/library/items', '/api/library/letters', '/api/library/search', '/api/library/home'].includes(route);
    const played = PLAYED_RE.exec(route);
    const item = ITEM_RE.exec(route);
    const trailer = TRAILER_RE.exec(route);
    if (!known && !played && !item && !trailer) return json(res, 404, { error: 'not_found' });
    if (played ? method !== 'POST' : !get) {
      res.setHeader('allow', played ? 'POST' : 'GET, HEAD');
      return json(res, 405, { error: 'method_not_allowed' });
    }
    const ctx = library.context(user);
    if (trailer) return await deps.trailers.serve(req, res, ctx, segment(trailer[1]!));
    if (route === '/api/library/views') return json(res, 200, { views: await library.views(ctx) });
    if (route === '/api/library/items') return json(res, 200, await library.items(ctx, params));
    if (route === '/api/library/letters') return json(res, 200, await library.letters(ctx, params));
    if (route === '/api/library/search') return json(res, 200, await library.search(ctx, params));
    if (route === '/api/library/home') return json(res, 200, await library.home(ctx));
    if ((m = played)) {
      const body = await readJsonBody(req);
      const watched = (body as { watched?: unknown }).watched;
      if (typeof watched !== 'boolean') throw new LibraryError(400, 'bad_request', 'watched must be true or false');
      return json(res, 200, await library.setPlayed(ctx, segment(m[1]!), watched));
    }
    if ((m = item)) return json(res, 200, await library.detail(ctx, segment(m[1]!)));
  } catch (err) {
    sendError(res, route, err);
  }
}
