// Library REST wire types (/api/library/*, type-only; re-exported by protocol.ts for the web app).
// Image URLs are relative to the app root and point at the /art proxy (`art/<id>/<Type>?tag=<tag>`): append
// `&w=<px>` for a width. Nothing here ever carries a Jellyfin token or the Jellyfin server URL.

export type LibraryKind = 'movies' | 'tvshows' | 'boxsets' | 'other';

/** Image URLs (only the ones the item has). */
export interface LibraryImages {
  primary?: string;
  backdrop?: string;
  thumb?: string;
  logo?: string;
}

export interface LibraryView {
  id: string;
  name: string;
  kind: LibraryKind;
  /** Films / series / collections in the library (null when Jellyfin couldn't count). */
  count: number | null;
  image: string | null;
}

/** movie | series | season | episode | boxset | trailer | video | ... (Jellyfin's type, lower case). */
export type LibraryItemType = string;

export interface LibraryItem {
  id: string;
  name: string;
  type: LibraryItemType;
  year: number | null;
  /** Seconds. */
  runtime: number | null;
  /** Official (parental) rating, e.g. "PG-13". */
  rating: string | null;
  communityRating: number | null;
  watched: boolean;
  /** 0..1 resume progress (0 = not started). */
  progress: number;
  /** Resume position in seconds (0 = none). */
  positionS: number;
  /** Jellyfin image tags by type (Primary, Backdrop, Thumb, Logo). */
  imageTags: Record<string, string>;
  images: LibraryImages;
  /** Series / seasons / collections: unwatched episodes or films. */
  unwatchedCount?: number;
  /** Episodes and seasons. */
  seriesId?: string;
  seriesName?: string;
  seasonId?: string;
  /** Episode number / season number (for a season: its number). */
  index?: number;
  seasonIndex?: number;
  /** Episodes in lists (season pages). */
  overview?: string;
}

export interface LibraryItemsResult {
  items: LibraryItem[];
  total: number;
  start: number;
}

export interface LibraryLetters {
  /** '#' (digits and symbols) and A–Z, only those with items, in rail order. */
  letters: string[];
  counts: Record<string, number>;
}

export interface LibraryPerson {
  id: string;
  name: string;
  /** Actor, Director, Writer, ... */
  kind: string | null;
  role: string | null;
  image: string | null;
}

export interface LibrarySearchResult {
  q: string;
  films: LibraryItem[];
  shows: LibraryItem[];
  episodes: LibraryItem[];
  people: LibraryPerson[];
}

export interface LibraryHome {
  continueWatching: LibraryItem[];
  nextUp: LibraryItem[];
  recentlyAdded: { library: { id: string; name: string; kind: LibraryKind }; items: LibraryItem[] }[];
  collections: LibraryItem[];
}

export interface AudioTrack {
  index: number;
  /** e.g. "English · DTS-HD MA 5.1" */
  label: string;
  language: string | null;
  codec: string;
  channels: string | null;
  default: boolean;
}

export interface SubtitleTrack {
  index: number;
  /** e.g. "English · SRT · Forced" */
  label: string;
  language: string | null;
  codec: string;
  forced: boolean;
  hearingImpaired: boolean;
  external: boolean;
  default: boolean;
}

export interface VideoSummary {
  /** e.g. "4K · Dolby Vision · HEVC" */
  label: string;
  /** 4K | 1080p | 720p | SD | null */
  resolution: string | null;
  /** SDR | HDR10 | HDR10+ | Dolby Vision | HLG | HDR | null */
  range: string | null;
  codec: string | null;
}

export interface LibraryChapter {
  name: string;
  /** Seconds. */
  start: number;
}

export interface LocalTrailer {
  /** Play with GET api/trailer/<id> (relative to the app root). */
  id: string;
  name: string;
  durationS: number | null;
}

export interface LibraryDetail extends LibraryItem {
  overview: string;
  genres: string[];
  studios: string[];
  tags: string[];
  criticRating: number | null;
  premiereDate: string | null;
  favorite: boolean;
  /** Top 10 people. */
  people: LibraryPerson[];
  media: { container: string | null; video: VideoSummary | null; audio: AudioTrack[]; subtitles: SubtitleTrack[] } | null;
  chapters: LibraryChapter[];
  trailers: { local: LocalTrailer[]; remote: { name: string; url: string }[] };
  /** Series: its seasons. */
  seasons?: LibraryItem[];
  /** Series: the next episode to watch (null when none). */
  nextUp?: LibraryItem | null;
  /** Season: its episodes (with progress). */
  episodes?: LibraryItem[];
  /** Collection: its films. */
  children?: LibraryItem[];
  /** Films and series: similar titles. */
  similar?: LibraryItem[];
}

export interface PlayedResult {
  id: string;
  watched: boolean;
}

/** Error body of every /api/library and /api/trailer failure. */
export interface LibraryError {
  /** not_linked | guest_read_only | bad_request | not_found | no_server | jellyfin_unauthorized | timeout | upstream */
  error: string;
  detail?: string;
}
