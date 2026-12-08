// The invented "Demo Library": about 40 films, 2 shows with seasons and episodes, 3 collections, 2 users + 1 guest,
// resume points per user, invented people and studios, chapters, media streams (video range, audio, subtitles) and
// local trailers (mp4, some mkv). Every title and name here is made up. Ids are stable (hash of a seed string).
import { createHash } from 'node:crypto';

export const SERVER_ID = hexId('server:demo-library');
export const SERVER_NAME = 'Demo Library';
export const TICKS_PER_SECOND = 10_000_000;

export function hexId(seed: string): string {
  return createHash('md5').update(seed).digest('hex');
}

export interface DemoUser {
  Id: string;
  Name: string;
  password: string;
  isAdmin: boolean;
}

export interface DemoPerson {
  Id: string;
  Name: string;
  PrimaryImageTag: string;
}

export interface DemoMediaStream {
  Type: 'Video' | 'Audio' | 'Subtitle';
  Index: number;
  Codec: string;
  Language?: string;
  Title?: string;
  Profile?: string;
  Channels?: number;
  ChannelLayout?: string;
  Width?: number;
  Height?: number;
  VideoRange?: string;
  VideoRangeType?: string;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsExternal?: boolean;
  IsHearingImpaired?: boolean;
}

export interface DemoItem {
  Id: string;
  Name: string;
  SortName: string;
  Type: 'CollectionFolder' | 'Movie' | 'Series' | 'Season' | 'Episode' | 'BoxSet' | 'Trailer';
  CollectionType?: 'movies' | 'tvshows' | 'boxsets';
  ParentId?: string;
  SeriesId?: string;
  SeriesName?: string;
  SeasonId?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  ProductionYear?: number;
  PremiereDate?: string;
  DateCreated: string;
  OfficialRating?: string;
  CommunityRating?: number;
  CriticRating?: number;
  RunTimeTicks?: number;
  Genres: string[];
  Tags: string[];
  Overview: string;
  Width?: number;
  Height?: number;
  VideoRangeType?: string;
  ImageTags: Record<string, string>;
  BackdropImageTags: string[];
  RemoteTrailers: { Url: string; Name: string }[];
  /** Ids of local trailers (Type Trailer). */
  localTrailerIds: string[];
  /** Child ids for BoxSets. */
  childIds: string[];
  /** Detail-only fields (Jellyfin sends them for a single item or when asked for in `fields`). */
  People?: { Id: string; Name: string; Role?: string; Type: string; PrimaryImageTag?: string }[];
  Studios?: { Name: string; Id: string }[];
  Chapters?: { Name: string; StartPositionTicks: number; ImageTag?: string }[];
  MediaStreams?: DemoMediaStream[];
  /** Container of the media file (videos), e.g. mp4, mkv. */
  Container?: string;
}

const FILMS: [string, number, string, number, string[], number][] = [
  // title, year, rating, minutes, genres, community rating
  ['The Lantern Keeper', 2019, 'PG', 104, ['Drama', 'Mystery'], 7.4],
  ['Seven Small Harbours', 2021, 'PG', 96, ['Drama', 'Romance'], 7.1],
  ['A Map of Quiet Rooms', 2016, 'PG-13', 112, ['Drama'], 6.8],
  ['The Copper Orchard', 2012, 'PG', 99, ['Family', 'Fantasy'], 6.5],
  ['Thursday at the Lighthouse', 2008, 'PG-13', 101, ['Comedy', 'Romance'], 6.9],
  ['Paper Comets', 2023, 'PG', 88, ['Animation', 'Family'], 7.8],
  ["The Clockmaker's Holiday", 1998, 'G', 94, ['Comedy', 'Family'], 6.2],
  ['Under the Salt Moon', 2020, 'R', 128, ['Thriller', 'Mystery'], 7.0],
  ['Northbound Marmalade', 2015, 'PG', 92, ['Comedy'], 6.1],
  ['The Velvet Ferry', 1987, 'PG-13', 117, ['Crime', 'Drama'], 7.3],
  ['Whistle for the Heron', 2011, 'G', 85, ['Family', 'Adventure'], 6.6],
  ['A Season of Kites', 2004, 'PG', 109, ['Drama'], 7.2],
  ['The Last Tram to Ollery', 1993, 'R', 121, ['Thriller', 'Crime'], 7.5],
  ['Glass Mountains, Green Rain', 2022, 'PG-13', 134, ['Science Fiction', 'Adventure'], 7.7],
  ['The Borrowed Violin', 1979, 'PG', 103, ['Drama', 'Music'], 7.9],
  ['Midnight at the Button Factory', 2017, 'PG-13', 98, ['Comedy', 'Mystery'], 6.4],
  ['Static over Pellbrook', 2013, 'R', 106, ['Horror', 'Mystery'], 6.0],
  ['The Fourteenth Tenant', 2009, 'R', 115, ['Thriller'], 6.7],
  ['Small Hours on Pell Street', 2001, 'PG-13', 97, ['Drama', 'Romance'], 6.9],
  ['The Orchid Cartographer', 2018, 'PG', 124, ['Adventure', 'Drama'], 7.6],
  ['Ironwood Station', 1984, 'PG-13', 110, ['Western', 'Drama'], 7.0],
  ['A Postcard from Nowhere in Particular', 2024, 'PG', 91, ['Comedy', 'Drama'], 7.2],
  ['The Gardener of Tide Island', 2010, 'PG', 108, ['Drama', 'Family'], 7.4],
  ['The Hollow Bells of Marrow Hill', 1996, 'R', 113, ['Horror'], 6.3],
  ['Fennimore and the Fog', 2014, 'G', 82, ['Animation', 'Family'], 7.1],
  ['The Saltwater Detective', 2006, 'PG-13', 105, ['Crime', 'Mystery'], 6.8],
  ['A Cinnamon Sky for Edda', 2019, 'PG', 100, ['Romance', 'Comedy'], 6.5],
  ['Riverlight Arcade', 1989, 'PG', 95, ['Comedy', 'Adventure'], 6.9],
  ['The Long Way to Quillford', 2003, 'PG-13', 119, ['Drama', 'Adventure'], 7.0],
  ['Seventeen Umbrellas', 2020, 'PG', 87, ['Comedy', 'Romance'], 6.6],
  ['The Weather Collector', 2025, 'PG', 116, ['Science Fiction', 'Drama'], 7.8],
  ['Moth and Marigold', 1975, 'PG', 102, ['Drama', 'Romance'], 7.3],
  ['The Tin Crown of Harrowby', 1999, 'PG', 111, ['Fantasy', 'Adventure'], 6.7],
  ['The Night Archive', 2021, 'R', 126, ['Thriller', 'Science Fiction'], 7.1],
  ['The Unremarkable Mr. Pim', 2007, 'PG', 93, ['Comedy'], 6.4],
  ['Lighthouse Radio', 2016, 'PG-13', 99, ['Drama', 'Music'], 7.0],
  ['Beneath the Pewter Sky', 1991, 'R', 131, ['War', 'Drama'], 7.6],
  ['The Puzzle Box Summer', 2012, 'G', 89, ['Family', 'Mystery'], 6.8],
  ["The Harbourmaster's Crossword", 2023, 'PG-13', 107, ['Mystery', 'Comedy'], 7.2],
  ['Echoes of Wrenfield', 1982, 'PG-13', 118, ['Mystery', 'Drama'], 7.4],
  ['The Marble Staircase', 2015, 'PG-13', 114, ['Drama'], 6.9],
  ['Juniper Junction', 2026, 'PG', 94, ['Western', 'Comedy'], 6.3],
  ['1001 Teaspoons of Thunder', 2005, 'PG', 90, ['Comedy', 'Family'], 6.6],
];

const STUDIOS = ['Pellbrook Pictures', 'Harbourlight Films', 'Tin Crown Studios', 'Quillford Features'];
const FIRST = ['Ines', 'Tobias', 'Marguerite', 'Osric', 'Lotte', 'Benedek', 'Wren', 'Casimir', 'Philippa', 'Anselm', 'Romilly', 'Evander'];
const LAST = ['Quarrington', 'Vell', 'Ashdown', 'Mirabeau', 'Fennick', 'Holloway', 'Treadgold', 'Ollerby'];

const CHAPTER_NAMES = ['Opening', 'The Arrival', 'A Quiet Evening', 'The Letter', 'Crossing Over', 'The Storm', 'Morning After', 'Finale', 'End Credits'];

const SHOWS: { name: string; year: number; rating: string; genres: string[]; seasons: number; episodes: number; minutes: number }[] = [
  { name: 'Neighbours of Fennick Lane', year: 2018, rating: 'TV-PG', genres: ['Comedy'], seasons: 2, episodes: 4, minutes: 24 },
  { name: 'The Quiet Observatory', year: 2021, rating: 'TV-14', genres: ['Drama', 'Science Fiction'], seasons: 2, episodes: 3, minutes: 48 },
];

const COLLECTIONS: { name: string; match: (title: string) => boolean }[] = [
  { name: 'Harbour Tales', match: (t) => /harbour|ferry|tide|saltwater|lighthouse/i.test(t) },
  { name: 'Lantern & Clockwork', match: (t) => /lantern|clockmaker|button|puzzle/i.test(t) },
  { name: 'Winter Evenings', match: (t) => /night|midnight|moon|fog|small hours/i.test(t) },
];

const sortName = (n: string) => n.replace(/^(the|a|an) /i, '');
const dateOf = (year: number, n: number) => new Date(Date.UTC(year, n % 12, 1 + (n % 27))).toISOString();

export interface DemoLibrary {
  views: DemoItem[];
  items: Map<string, DemoItem>;
  users: DemoUser[];
  guest: DemoUser;
  /** Invented cast and crew (search via /Persons, images by id). */
  people: DemoPerson[];
  /** userId → itemId → user data. */
  userData: Map<string, Map<string, { positionTicks: number; played: boolean; favorite: boolean; lastPlayed?: string }>>;
}

/** Word lists for the generated scale films (FAKE_JELLYFIN_FILMS): invented titles with a number, never a real one. */
const GEN_A = ['Cobalt', 'Copper', 'Velvet', 'Paper', 'Hollow', 'Silver', 'Northern', 'Quiet', 'Restless', 'Crooked', 'Lantern', 'Salt'];
const GEN_B = ['Orchard', 'Harbour', 'Comet', 'Lighthouse', 'Meadow', 'Signal', 'Ferry', 'Atlas', 'Garden', 'Engine', 'Tide', 'Kite'];
const GEN_GENRES = ['Drama', 'Comedy', 'Thriller', 'Romance', 'Family', 'Animation', 'Mystery', 'Adventure', 'Science Fiction', 'Documentary', 'Horror', 'Fantasy'];
const GEN_RATINGS = ['G', 'PG', 'PG-13', 'R', 'NC-17', ''];
const GEN_WORDS = 'an invented story about a small town where a stubborn inventor and a travelling musician find a map that leads them across rivers and cold mountains while old friends keep secrets and the winter comes early'.split(' ');

export interface DemoLibraryOptions {
  /** Extra generated films (scale tests: e.g. 900), with realistic metadata and invented numbered titles. */
  extraFilms?: number;
}

export function buildDemoLibrary(opts: DemoLibraryOptions = {}): DemoLibrary {
  const items = new Map<string, DemoItem>();
  const add = (it: DemoItem) => {
    items.set(it.Id, it);
    return it;
  };
  const base = (id: string, name: string, type: DemoItem['Type'], extra: Partial<DemoItem> = {}): DemoItem => ({
    Id: id,
    Name: name,
    SortName: sortName(name),
    Type: type,
    DateCreated: '2024-01-01T00:00:00.000Z',
    Genres: [],
    Tags: [],
    Overview: '',
    ImageTags: { Primary: hexId(`tag:${id}:primary`).slice(0, 16) },
    BackdropImageTags: [],
    RemoteTrailers: [],
    localTrailerIds: [],
    childIds: [],
    ...extra,
  });

  const movies = add(base(hexId('view:movies'), 'Films', 'CollectionFolder', { CollectionType: 'movies' }));
  const shows = add(base(hexId('view:shows'), 'Shows', 'CollectionFolder', { CollectionType: 'tvshows' }));
  const boxsets = add(base(hexId('view:collections'), 'Collections', 'CollectionFolder', { CollectionType: 'boxsets' }));

  const people: DemoPerson[] = [];
  for (const [fi, f] of FIRST.entries()) {
    for (const [li, l] of LAST.entries()) {
      if ((fi + li) % 3 !== 0) continue;
      const name = `${f} ${l}`;
      const pid = hexId(`person:${name}`);
      people.push({ Id: pid, Name: name, PrimaryImageTag: hexId(`tag:${pid}:primary`).slice(0, 16) });
    }
  }
  const castOf = (i: number) => {
    const n = 4 + (i % 10); // 4..13 people (more than 10 for some films)
    return Array.from({ length: n }, (_, k) => {
      const p = people[(i * 7 + k * 5) % people.length]!;
      return k === 0
        ? { Id: p.Id, Name: p.Name, Type: 'Director', PrimaryImageTag: p.PrimaryImageTag }
        : { Id: p.Id, Name: p.Name, Role: `Character ${k}`, Type: 'Actor', ...(k % 3 ? { PrimaryImageTag: p.PrimaryImageTag } : {}) };
    }).filter((p, k, all) => all.findIndex((x) => x.Id === p.Id) === k);
  };
  const chaptersOf = (seconds: number, n: number) =>
    Array.from({ length: n }, (_, k) => ({ Name: CHAPTER_NAMES[k % CHAPTER_NAMES.length]!, StartPositionTicks: Math.round((seconds * k) / n) * TICKS_PER_SECOND }));
  const filmStreams = (i: number, uhd: boolean, hdr: boolean): DemoMediaStream[] => {
    const streams: DemoMediaStream[] = [
      {
        Type: 'Video',
        Index: 0,
        Codec: uhd ? 'hevc' : 'h264',
        Width: uhd ? 3840 : 1920,
        Height: uhd ? 2160 : 1080,
        VideoRange: hdr ? 'HDR' : 'SDR',
        VideoRangeType: hdr ? (i % 4 === 0 ? 'DOVIWithHDR10' : 'HDR10') : 'SDR',
        IsDefault: true,
      },
    ];
    if (i % 3 === 0) streams.push({ Type: 'Audio', Index: 1, Codec: 'dts', Profile: 'DTS-HD MA', Language: 'eng', Channels: 6, ChannelLayout: '5.1', IsDefault: true });
    else if (i % 3 === 1) streams.push({ Type: 'Audio', Index: 1, Codec: 'truehd', Profile: 'Dolby TrueHD + Dolby Atmos', Language: 'eng', Channels: 8, ChannelLayout: '7.1', IsDefault: true });
    else streams.push({ Type: 'Audio', Index: 1, Codec: 'aac', Language: 'eng', Channels: 2, ChannelLayout: 'stereo', IsDefault: true });
    streams.push({ Type: 'Audio', Index: 2, Codec: 'ac3', Language: 'fre', Channels: 6, ChannelLayout: '5.1' });
    streams.push({ Type: 'Subtitle', Index: 3, Codec: 'subrip', Language: 'eng', IsDefault: false });
    streams.push({ Type: 'Subtitle', Index: 4, Codec: 'pgssub', Language: 'eng', IsHearingImpaired: true });
    if (i % 2 === 0) streams.push({ Type: 'Subtitle', Index: 5, Codec: 'subrip', Language: 'fre', IsForced: true, IsExternal: true });
    return streams;
  };

  FILMS.forEach(([title, year, rating, minutes, genres, community], i) => {
    const id = hexId(`film:${title}`);
    const trailers: string[] = [];
    if (i % 3 === 0) {
      const tid = hexId(`trailer:${title}`);
      trailers.push(tid);
      // Every other trailer is an mkv file (not browser-playable: the add-on asks for an mp4 transcode).
      const container = i % 6 === 3 ? 'mkv' : 'mp4';
      add(
        base(tid, `${title} (trailer)`, 'Trailer', {
          ParentId: id,
          RunTimeTicks: 3 * TICKS_PER_SECOND,
          ImageTags: {},
          Container: container,
          MediaStreams: [
            { Type: 'Video', Index: 0, Codec: container === 'mkv' ? 'hevc' : 'h264', Width: 1920, Height: 1080, VideoRange: 'SDR', VideoRangeType: 'SDR' },
            { Type: 'Audio', Index: 1, Codec: 'aac', Language: 'eng', Channels: 2 },
          ],
        }),
      );
    }
    const uhd = i % 5 === 0;
    const hdr = uhd && i % 2 === 0;
    add(
      base(id, title, 'Movie', {
        ParentId: movies.Id,
        ProductionYear: year,
        PremiereDate: dateOf(year, i),
        DateCreated: new Date(Date.UTC(2024, 0, 1) + i * 86_400_000 * 9).toISOString(),
        OfficialRating: rating,
        CommunityRating: community,
        CriticRating: Math.round(community * 10 + ((i * 7) % 15) - 5),
        RunTimeTicks: minutes * 60 * TICKS_PER_SECOND,
        Genres: genres,
        Tags: i % 4 === 0 ? ['Blu-ray'] : [],
        Overview: `An invented film from the Demo Library (${year}).`,
        Width: uhd ? 3840 : 1920,
        Height: uhd ? 2160 : 1080,
        VideoRangeType: hdr ? 'HDR10' : 'SDR',
        People: castOf(i),
        Studios: [{ Name: STUDIOS[i % STUDIOS.length]!, Id: hexId(`studio:${STUDIOS[i % STUDIOS.length]}`) }],
        Chapters: chaptersOf(minutes * 60, 4 + (i % 5)),
        MediaStreams: filmStreams(i, uhd, hdr),
        Container: i % 2 ? 'mkv' : 'mp4',
        BackdropImageTags: [hexId(`tag:${id}:backdrop`).slice(0, 16)],
        RemoteTrailers: i % 2 === 1 ? [{ Url: `https://www.youtube.com/watch?v=demo${String(i).padStart(7, '0')}`, Name: 'Trailer' }] : [],
        localTrailerIds: trailers,
      }),
    );
  });

  for (let i = 0; i < (opts.extraFilms ?? 0); i++) {
    const title = `${GEN_A[i % GEN_A.length]} ${GEN_B[Math.floor(i / GEN_A.length) % GEN_B.length]} ${Math.floor(i / (GEN_A.length * GEN_B.length)) + 2}`;
    const id = hexId(`genfilm:${i}`);
    const words = Array.from({ length: 70 + (i % 40) }, (_, k) => GEN_WORDS[(i * 3 + k * 7) % GEN_WORDS.length]).join(' ');
    const year = 1960 + (i % 64);
    add(
      base(id, title, 'Movie', {
        ParentId: movies.Id,
        ProductionYear: year,
        PremiereDate: dateOf(year, i),
        DateCreated: new Date(Date.UTC(2023, 0, 1) + i * 3_600_000).toISOString(),
        ...(GEN_RATINGS[i % GEN_RATINGS.length] ? { OfficialRating: GEN_RATINGS[i % GEN_RATINGS.length] } : {}),
        CommunityRating: 4 + ((i * 37) % 50) / 10,
        CriticRating: 30 + ((i * 13) % 70),
        RunTimeTicks: (80 + ((i * 11) % 80)) * 60 * TICKS_PER_SECOND,
        Genres: [GEN_GENRES[i % GEN_GENRES.length]!, GEN_GENRES[(i * 5 + 3) % GEN_GENRES.length]!].filter((g, k, a) => a.indexOf(g) === k),
        Tags: ['Blu-ray', 'Director cut', 'Festival', 'Remastered', 'Subtitled'].slice(0, 1 + (i % 5)),
        Overview: words.charAt(0).toUpperCase() + words.slice(1) + '.',
        Width: 1920,
        Height: 1080,
        VideoRangeType: 'SDR',
        People: castOf(i),
        Studios: [{ Name: STUDIOS[i % STUDIOS.length]!, Id: hexId(`studio:${STUDIOS[i % STUDIOS.length]}`) }],
        Chapters: chaptersOf(5400, 6),
        MediaStreams: filmStreams(i, false, false),
        Container: 'mkv',
        BackdropImageTags: [hexId(`tag:${id}:backdrop`).slice(0, 16)],
        RemoteTrailers: [],
        localTrailerIds: [],
      }),
    );
  }

  for (const show of SHOWS) {
    const sid = hexId(`series:${show.name}`);
    add(
      base(sid, show.name, 'Series', {
        ParentId: shows.Id,
        ProductionYear: show.year,
        OfficialRating: show.rating,
        CommunityRating: 7.5,
        Genres: show.genres,
        Overview: 'An invented series from the Demo Library.',
        BackdropImageTags: [hexId(`tag:${sid}:backdrop`).slice(0, 16)],
      }),
    );
    for (let s = 1; s <= show.seasons; s++) {
      const seasonId = hexId(`season:${show.name}:${s}`);
      add(base(seasonId, `Season ${s}`, 'Season', { ParentId: sid, SeriesId: sid, SeriesName: show.name, IndexNumber: s, ProductionYear: show.year + s - 1 }));
      for (let e = 1; e <= show.episodes; e++) {
        const eid = hexId(`episode:${show.name}:${s}:${e}`);
        add(
          base(eid, `Episode ${e} of season ${s}`, 'Episode', {
            ParentId: seasonId,
            SeriesId: sid,
            SeriesName: show.name,
            SeasonId: seasonId,
            IndexNumber: e,
            ParentIndexNumber: s,
            ProductionYear: show.year + s - 1,
            OfficialRating: show.rating,
            RunTimeTicks: show.minutes * 60 * TICKS_PER_SECOND,
            Genres: show.genres,
            Overview: 'An invented episode.',
            Chapters: chaptersOf(show.minutes * 60, 3),
            Container: 'mkv',
            MediaStreams: [
              { Type: 'Video', Index: 0, Codec: 'h264', Width: 1920, Height: 1080, VideoRange: 'SDR', VideoRangeType: 'SDR', IsDefault: true },
              { Type: 'Audio', Index: 1, Codec: 'eac3', Language: 'eng', Channels: 6, ChannelLayout: '5.1', IsDefault: true },
              { Type: 'Subtitle', Index: 2, Codec: 'subrip', Language: 'eng' },
            ],
          }),
        );
      }
    }
  }

  const films = [...items.values()].filter((i) => i.Type === 'Movie');
  for (const c of COLLECTIONS) {
    const id = hexId(`collection:${c.name}`);
    add(base(id, c.name, 'BoxSet', { ParentId: boxsets.Id, childIds: films.filter((f) => c.match(f.Name)).map((f) => f.Id), Overview: 'An invented collection.' }));
  }

  // Demo passwords are "demo-<name>" (e.g. demo-ada), built here so no credential literal sits in the source.
  const demoPassword = (name: string) => `demo-${name.toLowerCase()}`;
  const users: DemoUser[] = [
    { Id: hexId('user:ada'), Name: 'Ada', password: demoPassword('Ada'), isAdmin: true },
    { Id: hexId('user:bram'), Name: 'Bram', password: demoPassword('Bram'), isAdmin: false },
  ];
  const guest: DemoUser = { Id: hexId('user:guest'), Name: 'Guest', password: '', isAdmin: false };

  const userData: DemoLibrary['userData'] = new Map();
  const ud = (u: DemoUser) => {
    const m = new Map<string, { positionTicks: number; played: boolean; favorite: boolean; lastPlayed?: string }>();
    userData.set(u.Id, m);
    return m;
  };
  const ada = ud(users[0]!);
  const bram = ud(users[1]!);
  ud(guest);
  const film = (n: number) => films[n]!.Id;
  ada.set(film(0), { positionTicks: 42 * 60 * TICKS_PER_SECOND, played: false, favorite: true, lastPlayed: '2026-11-20T20:00:00.000Z' });
  ada.set(film(7), { positionTicks: 75 * 60 * TICKS_PER_SECOND, played: false, favorite: false, lastPlayed: '2026-11-25T21:00:00.000Z' });
  ada.set(film(2), { positionTicks: 0, played: true, favorite: false, lastPlayed: '2026-10-01T20:00:00.000Z' });
  ada.set(film(5), { positionTicks: 0, played: true, favorite: true, lastPlayed: '2026-09-01T18:00:00.000Z' });
  ada.set(hexId('episode:Neighbours of Fennick Lane:1:1'), { positionTicks: 0, played: true, favorite: false, lastPlayed: '2026-11-28T19:00:00.000Z' });
  ada.set(hexId('episode:Neighbours of Fennick Lane:1:2'), { positionTicks: 0, played: true, favorite: false, lastPlayed: '2026-11-29T19:00:00.000Z' });
  bram.set(film(13), { positionTicks: 18 * 60 * TICKS_PER_SECOND, played: false, favorite: false, lastPlayed: '2026-11-30T20:00:00.000Z' });
  bram.set(hexId('episode:The Quiet Observatory:1:1'), { positionTicks: 30 * 60 * TICKS_PER_SECOND, played: false, favorite: false, lastPlayed: '2026-12-01T20:00:00.000Z' });

  return { views: [movies, shows, boxsets], items, users, guest, people, userData };
}
