import { describe, expect, it } from 'vitest';
import { browserPlayable } from '../src/library-http.js';
import { audioTrack, languageName, subtitleTrack, videoSummary } from '../src/library-media.js';
import { artUrl, parseBrowse, toItem, toItemsQuery } from '../src/library.js';

const p = (s: string) => new URLSearchParams(s);

describe('media stream labels', () => {
  it('audio: language · codec channels', () => {
    expect(audioTrack({ Type: 'Audio', Index: 1, Codec: 'dts', Profile: 'DTS-HD MA', Language: 'eng', Channels: 6 }).label).toBe('English · DTS-HD MA 5.1');
    expect(audioTrack({ Type: 'Audio', Codec: 'dts', Profile: 'DTS-HD MA + DTS:X', Language: 'ger', Channels: 8 }).label).toBe('German · DTS:X 7.1');
    expect(audioTrack({ Type: 'Audio', Codec: 'truehd', Profile: 'Dolby TrueHD + Dolby Atmos', Language: 'fre', Channels: 8 }).label).toBe('French · TrueHD Atmos 7.1');
    expect(audioTrack({ Type: 'Audio', Codec: 'eac3', Language: 'und', Channels: 6 }).label).toBe('Dolby Digital+ 5.1');
    expect(audioTrack({ Type: 'Audio', Codec: 'aac', Channels: 2 }).label).toBe('AAC Stereo');
    expect(audioTrack({ Type: 'Audio', Codec: 'pcm_s24le', ChannelLayout: '5.1(side)' }).label).toBe('PCM 5.1');
    expect(languageName('xx-invalid-')).toBe('XX-INVALID-');
  });

  it('subtitles: language · format · flags', () => {
    expect(subtitleTrack({ Type: 'Subtitle', Index: 4, Codec: 'subrip', Language: 'eng' }).label).toBe('English · SRT');
    const forced = subtitleTrack({ Type: 'Subtitle', Codec: 'pgssub', Language: 'fre', IsForced: true, IsHearingImpaired: true, IsExternal: true });
    expect(forced).toMatchObject({ label: 'French · PGS · Forced · SDH', forced: true, hearingImpaired: true, external: true, codec: 'PGS' });
  });

  it('video: resolution · range · codec', () => {
    expect(videoSummary({ Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160, VideoRange: 'HDR', VideoRangeType: 'DOVIWithHDR10' })).toEqual({
      label: '4K · Dolby Vision · HEVC',
      resolution: '4K',
      range: 'Dolby Vision',
      codec: 'HEVC',
    });
    expect(videoSummary({ Type: 'Video', Codec: 'h264', Width: 1920, Height: 800, VideoRange: 'SDR' }).label).toBe('1080p · H.264');
  });

  it('trailers: browser-playable containers and codecs', () => {
    const t = (Container: string, Codec: string) => ({ Id: 'x', Name: 'x', Type: 'Trailer', MediaSources: [{ Container, MediaStreams: [{ Type: 'Video', Codec }] }] });
    expect(browserPlayable(t('mp4', 'h264'))).toBe(true);
    expect(browserPlayable(t('mov,mp4,m4a,3gp,3g2,mj2', 'h264'))).toBe(true);
    expect(browserPlayable(t('webm', 'vp9'))).toBe(true);
    expect(browserPlayable(t('mkv', 'h264'))).toBe(false);
    expect(browserPlayable(t('mp4', 'mpeg2video'))).toBe(false);
  });
});

describe('browse query mapping', () => {
  it('library parent: recursive over the default type, sort + order, filters, letter', () => {
    const q = toItemsQuery(parseBrowse(p('parent=abc&sort=added&filters=unwatched,4k&genre=Drama|Comedy&decade=1990s&tag=Blu-ray&letter=t&start=20&limit=10')), 'movies');
    expect(q).toMatchObject({
      parentId: 'abc',
      recursive: true,
      includeItemTypes: ['Movie'],
      sortBy: ['DateCreated', 'SortName'],
      sortOrder: 'Descending',
      filters: ['IsUnplayed'],
      is4K: true,
      genres: ['Drama', 'Comedy'],
      years: [1990, 1991, 1992, 1993, 1994, 1995, 1996, 1997, 1998, 1999],
      tags: ['Blu-ray'],
      nameStartsWith: 'T',
      startIndex: 20,
      limit: 10,
    });
    expect(q.hasHdr).toBeUndefined();
    expect(toItemsQuery(parseBrowse(p('parent=abc&letter=%23&sort=year&order=asc')), 'tvshows')).toMatchObject({
      includeItemTypes: ['Series'],
      nameLessThan: 'A',
      sortBy: ['ProductionYear', 'PremiereDate', 'SortName'],
      sortOrder: 'Ascending',
    });
    expect(toItemsQuery(parseBrowse(p('sort=runtime')), null)).toMatchObject({ recursive: true, includeItemTypes: ['Movie', 'Series'], sortBy: ['Runtime', 'SortName'], sortOrder: 'Ascending' });
    expect(toItemsQuery(parseBrowse(p('sort=rating')), null)).toMatchObject({ sortBy: ['CommunityRating', 'SortName'], sortOrder: 'Descending' });
    // A non-library parent (collection, season) lists its children.
    const box = toItemsQuery(parseBrowse(p('parent=box1')), null);
    expect(box.recursive).toBe(false);
    expect(box.includeItemTypes).toBeUndefined();
    expect(toItemsQuery(parseBrowse(p('parent=s1&type=episode')), null)).toMatchObject({ recursive: true, includeItemTypes: ['Episode'] });
    expect(toItemsQuery(parseBrowse(p('filters=hdr')), null).fields).toContain('MediaStreams');
  });

  it('rejects bad params', () => {
    for (const bad of ['sort=random', 'order=up', 'filters=shiny', 'type=song', 'letter=AB', 'decade=19', 'limit=0', 'start=-1', 'parent=../x', 'filters=watched,unwatched']) {
      expect(() => parseBrowse(p(bad)), bad).toThrow();
    }
    expect(parseBrowse(p('limit=5000')).limit).toBe(200);
  });

  it('items: progress, images through /art, series artwork for episodes', () => {
    const film = toItem({
      Id: 'f1',
      Name: 'F',
      Type: 'Movie',
      RunTimeTicks: 6000 * 10_000_000,
      ProductionYear: 2001,
      OfficialRating: 'PG',
      CommunityRating: 7.1,
      ImageTags: { Primary: 'p1', Logo: 'l1' },
      BackdropImageTags: ['b1'],
      UserData: { PlaybackPositionTicks: 1500 * 10_000_000, Played: false },
    });
    expect(film).toMatchObject({ runtime: 6000, progress: 0.25, positionS: 1500, rating: 'PG', watched: false, type: 'movie' });
    expect(film.images).toEqual({ primary: 'art/f1/Primary?tag=p1', backdrop: 'art/f1/Backdrop?tag=b1', logo: 'art/f1/Logo?tag=l1' });
    expect(film.imageTags).toEqual({ Primary: 'p1', Logo: 'l1', Backdrop: 'b1' });
    const ep = toItem({ Id: 'e1', Name: 'E', Type: 'Episode', SeriesId: 's1', SeriesPrimaryImageTag: 'sp', ParentBackdropItemId: 's1', ParentBackdropImageTags: ['sb'], IndexNumber: 3, ParentIndexNumber: 2 });
    expect(ep.images).toEqual({ primary: 'art/s1/Primary?tag=sp', backdrop: 'art/s1/Backdrop?tag=sb' });
    expect(ep).toMatchObject({ index: 3, seasonIndex: 2, seriesId: 's1' });
    expect(artUrl('x/../y', 'Primary', 't')).toBeUndefined();
  });
});
