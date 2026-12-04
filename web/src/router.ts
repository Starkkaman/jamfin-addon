// Hash router: `#/<name>/<arg>?<query>`. Views register by name; the shell mounts the matching view in #view.
// A view may implement update() to take a new URL of the same route without being rebuilt (the browser keeps its
// search field focused and its grid while the filters change).
export interface Route {
  /** '' (home), 'browse', 'item', 'trailer', 'search', 'tv', 'night', 'accounts', ... */
  name: string;
  /** The path segment after the name (an id), or ''. */
  arg: string;
  query: URLSearchParams;
  /** The raw hash without '#'. */
  raw: string;
}

export interface View {
  el: HTMLElement;
  /** Top bar title. */
  title: string;
  /** Show a back arrow instead of the house title (detail pages). */
  back?: boolean;
  /** Phone: show the TV strip under the top bar. */
  strip?: boolean;
  /** Full-bleed page without the phone bottom nav (trailer player). */
  immersive?: boolean;
  /** Which bottom-nav / rail entry is active. */
  nav: 'library' | 'tv' | 'night' | 'accounts';
  /** Same route name, new URL: return true when handled in place. */
  update?(r: Route): boolean;
  dispose?(): void;
}

export type ViewFactory = (r: Route) => View;
const routes = new Map<string, ViewFactory>();

/** Register a view for `#/<name>...` ('' = home). Task B adds tv / night / accounts this way. */
export function registerRoute(name: string, factory: ViewFactory) {
  routes.set(name, factory);
}
export const routeFactory = (name: string) => routes.get(name);

export function parseHash(hash = location.hash): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [path = '/', q = ''] = raw.split('?', 2) as [string, string?];
  const parts = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  return { name: parts[0] ?? '', arg: parts.slice(1).join('/'), query: new URLSearchParams(q), raw };
}

/** Build a hash: href('browse', id, {sort: 'added'}). */
export function href(name: string, arg?: string, query?: Record<string, string | null | undefined> | URLSearchParams): string {
  let h = `#/${name}${arg ? `/${encodeURIComponent(arg)}` : ''}`;
  const q = query instanceof URLSearchParams ? query : new URLSearchParams(Object.entries(query ?? {}).filter((e): e is [string, string] => !!e[1]));
  const s = q.toString();
  if (s) h += `?${s}`;
  return h;
}

/** Navigate (a new history entry, so Back works) or replace the current entry. */
export function go(h: string, replace = false) {
  if (location.hash === h) return;
  if (replace) {
    history.replaceState(history.state, '', h);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = h;
}
