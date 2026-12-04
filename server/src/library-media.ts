// Media stream summaries for the detail page: audio ("English · DTS-HD MA 5.1"), subtitles ("English · SRT · Forced"),
// video ("4K · Dolby Vision · HEVC"). Pure functions over Jellyfin's MediaStream objects.
import type { AudioTrack, SubtitleTrack, VideoSummary } from './library-types.js';

export interface JfMediaStream {
  Type?: string;
  Index?: number;
  Codec?: string;
  Language?: string;
  Profile?: string;
  Title?: string;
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

const languages = new Intl.DisplayNames(['en'], { type: 'language' });

/** ISO 639 code (eng, fre, de, ...) → English name; null when unknown/undetermined. */
export function languageName(code: string | undefined): string | null {
  const c = (code ?? '').trim();
  if (!c || /^(und|unk|mis|zxx|mul|root)$/i.test(c)) return null;
  try {
    const name = languages.of(c);
    return name && name.toLowerCase() !== c.toLowerCase() && name !== 'root' ? name : c.toUpperCase();
  } catch {
    return c.toUpperCase();
  }
}

export function audioCodecLabel(s: JfMediaStream): string {
  const codec = (s.Codec ?? '').toLowerCase();
  const profile = s.Profile ?? '';
  const atmos = /atmos/i.test(profile) ? ' Atmos' : '';
  switch (codec) {
    case 'dts':
    case 'dca':
      if (/DTS:X/i.test(profile)) return 'DTS:X';
      if (/\bMA\b/.test(profile)) return 'DTS-HD MA';
      if (/HRA|\bHR\b/.test(profile)) return 'DTS-HD HRA';
      if (/\bES\b/.test(profile)) return 'DTS-ES';
      return 'DTS';
    case 'truehd':
    case 'mlp':
      return `TrueHD${atmos}`;
    case 'eac3':
      return `Dolby Digital+${atmos}`;
    case 'ac3':
      return 'Dolby Digital';
    case 'aac':
      return 'AAC';
    case 'mp3':
      return 'MP3';
    case 'mp2':
      return 'MP2';
    case 'flac':
      return 'FLAC';
    case 'alac':
      return 'ALAC';
    case 'opus':
      return 'Opus';
    case 'vorbis':
      return 'Vorbis';
    default:
      if (codec.startsWith('pcm')) return 'PCM';
      return codec ? codec.toUpperCase() : 'Unknown';
  }
}

export function channelsLabel(s: JfMediaStream): string | null {
  const byCount: Record<number, string> = { 1: 'Mono', 2: 'Stereo', 3: '2.1', 6: '5.1', 7: '6.1', 8: '7.1' };
  if (s.Channels && byCount[s.Channels]) return byCount[s.Channels]!;
  const layout = (s.ChannelLayout ?? '').replace(/\(.*\)$/, '').trim();
  if (layout) return layout === 'stereo' ? 'Stereo' : layout === 'mono' ? 'Mono' : layout;
  return s.Channels ? `${s.Channels} ch` : null;
}

export function audioTrack(s: JfMediaStream): AudioTrack {
  const language = languageName(s.Language);
  const codec = audioCodecLabel(s);
  const channels = channelsLabel(s);
  const tech = channels ? `${codec} ${channels}` : codec;
  return { index: s.Index ?? 0, label: language ? `${language} · ${tech}` : tech, language, codec, channels, default: s.IsDefault === true };
}

const SUBTITLE_CODECS: Record<string, string> = {
  subrip: 'SRT',
  srt: 'SRT',
  ass: 'ASS',
  ssa: 'SSA',
  pgssub: 'PGS',
  pgs: 'PGS',
  hdmv_pgs_subtitle: 'PGS',
  dvdsub: 'VobSub',
  dvd_subtitle: 'VobSub',
  vobsub: 'VobSub',
  webvtt: 'WebVTT',
  vtt: 'WebVTT',
  mov_text: 'MOV text',
  dvbsub: 'DVB',
  dvb_subtitle: 'DVB',
};

export function subtitleTrack(s: JfMediaStream): SubtitleTrack {
  const language = languageName(s.Language);
  const raw = (s.Codec ?? '').toLowerCase();
  const codec = SUBTITLE_CODECS[raw] ?? (raw ? raw.toUpperCase() : 'Unknown');
  const forced = s.IsForced === true;
  const hearingImpaired = s.IsHearingImpaired === true;
  const parts = [language ?? 'Unknown language', codec, ...(forced ? ['Forced'] : []), ...(hearingImpaired ? ['SDH'] : [])];
  return {
    index: s.Index ?? 0,
    label: parts.join(' · '),
    language,
    codec,
    forced,
    hearingImpaired,
    external: s.IsExternal === true,
    default: s.IsDefault === true,
  };
}

export function resolutionOf(width: number | undefined, height: number | undefined): string | null {
  const w = width ?? 0;
  const h = height ?? 0;
  if (!w && !h) return null;
  if (w >= 3800 || h >= 2100) return '4K';
  if (w >= 1900 || h >= 1060) return '1080p';
  if (w >= 1260 || h >= 700) return '720p';
  return 'SD';
}

/** Jellyfin VideoRangeType / VideoRange → a label (null when unknown). */
export function videoRangeOf(s: JfMediaStream): string | null {
  const t = (s.VideoRangeType ?? '').toUpperCase();
  if (t.startsWith('DOVI')) return 'Dolby Vision';
  if (t === 'HDR10PLUS') return 'HDR10+';
  if (t === 'HDR10') return 'HDR10';
  if (t === 'HLG') return 'HLG';
  if (t === 'SDR') return 'SDR';
  const r = (s.VideoRange ?? '').toUpperCase();
  if (r === 'HDR') return 'HDR';
  if (r === 'SDR') return 'SDR';
  return null;
}

/** True for a video stream in an HDR range (HDR10, HDR10+, HLG, Dolby Vision). */
export function isHdrStream(s: JfMediaStream): boolean {
  const range = videoRangeOf(s);
  return range !== null && range !== 'SDR';
}

const VIDEO_CODECS: Record<string, string> = { hevc: 'HEVC', h265: 'HEVC', h264: 'H.264', avc: 'H.264', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg2video: 'MPEG-2', vc1: 'VC-1', mpeg4: 'MPEG-4' };

export function videoSummary(s: JfMediaStream): VideoSummary {
  const resolution = resolutionOf(s.Width, s.Height);
  const range = videoRangeOf(s);
  const raw = (s.Codec ?? '').toLowerCase();
  const codec = raw ? (VIDEO_CODECS[raw] ?? raw.toUpperCase()) : null;
  const label = [resolution, range === 'SDR' ? null : range, codec].filter(Boolean).join(' · ');
  return { label, resolution, range, codec };
}

export function streamsSummary(streams: JfMediaStream[]): { video: VideoSummary | null; audio: AudioTrack[]; subtitles: SubtitleTrack[] } {
  const video = streams.find((s) => s.Type === 'Video');
  return {
    video: video ? videoSummary(video) : null,
    audio: streams.filter((s) => s.Type === 'Audio').map(audioTrack),
    subtitles: streams.filter((s) => s.Type === 'Subtitle').map(subtitleTrack),
  };
}
