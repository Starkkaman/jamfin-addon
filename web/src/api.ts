// REST helper for /api/library/* (relative URLs: the panel lives under /api/hassio_ingress/<token>/).
// Dev mode: the page's `?as=<HA user id>` is passed on.
import type {
  LibraryDetail,
  LibraryHome,
  LibraryItemsResult,
  LibraryLetters,
  LibrarySearchResult,
  LibraryView,
  PlayedResult,
} from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

function withAs(path: string): string {
  const as = new URLSearchParams(location.search).get('as');
  if (!as) return path;
  return `${path}${path.includes('?') ? '&' : '?'}as=${encodeURIComponent(as)}`;
}

/** Relative URL for a server path (also for <video src>). */
export const apiUrl = (path: string) => withAs(path);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(withAs(path), { ...init, headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (!res.ok) {
    let code = 'error';
    try {
      code = ((await res.json()) as { error?: string }).error ?? code;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, code);
  }
  return (await res.json()) as T;
}

const qs = (p: Record<string, string | number | null | undefined>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== null && v !== undefined && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
};

export const api = {
  views: () => call<{ views: LibraryView[] }>('api/library/views').then((r) => r.views),
  home: () => call<LibraryHome>('api/library/home'),
  items: (p: Record<string, string | number | null | undefined>) => call<LibraryItemsResult>(`api/library/items${qs(p)}`),
  letters: (p: Record<string, string | number | null | undefined>) => call<LibraryLetters>(`api/library/letters${qs(p)}`),
  search: (q: string, types?: string) => call<LibrarySearchResult>(`api/library/search${qs({ q, types })}`),
  item: (id: string) => call<LibraryDetail>(`api/library/item/${encodeURIComponent(id)}`),
  played: (id: string, watched: boolean) =>
    call<PlayedResult>(`api/library/item/${encodeURIComponent(id)}/played`, { method: 'POST', body: JSON.stringify({ watched }) }),
};

/** A friendly line for an API failure. */
export function apiMessage(err: unknown): string {
  const code = err instanceof ApiError ? err.code : 'error';
  switch (code) {
    case 'not_linked':
      return 'Link your Jellyfin account to browse the library.';
    case 'guest_read_only':
      return 'The guest view is read-only.';
    case 'not_found':
      return 'That isn’t in the library any more.';
    case 'no_server':
      return 'No Jellyfin server is known yet.';
    case 'jellyfin_unauthorized':
      return 'Jellyfin no longer accepts your link. Link your account again.';
    case 'timeout':
      return 'Jellyfin took too long to answer. Try again.';
    case 'network':
      return 'Can’t reach the add-on. Check the connection.';
    default:
      return 'Jellyfin couldn’t answer that. Try again.';
  }
}
