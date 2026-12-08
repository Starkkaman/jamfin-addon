// Generated media for the fake Jellyfin: PNG images (a colour per item, a lighter band) and trailer byte blobs that
// start like an MP4, WebM or MKV file (not decodable video; enough for Range and proxy tests).
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** A solid-colour RGB PNG with a lighter band across the middle. */
export function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const row = Buffer.alloc(1 + width * 3);
  const band = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row.set(rgb, 1 + x * 3);
    band.set(rgb.map((c) => Math.min(255, c + 60)), 1 + x * 3);
  }
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) rows.push(y > height * 0.45 && y < height * 0.55 ? band : row);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The PNG grown to about `bytes` with a private ancillary chunk of random filler (browsers skip it): real poster
 *  sizes without real pictures. */
export function padPng(png: Buffer, bytes: number): Buffer {
  const pad = bytes - png.length - 12;
  if (pad <= 0) return png;
  const end = png.length - 12; // IEND chunk
  return Buffer.concat([png.subarray(0, end), chunk('jfPd', randomBytes(pad)), png.subarray(end)]);
}

/** A stable colour for an id. */
export function colourOf(id: string): [number, number, number] {
  const h = createHash('md5').update(id).digest();
  return [40 + (h[0]! % 150), 40 + (h[1]! % 150), 40 + (h[2]! % 150)];
}

/** Trailer bytes: an MP4 `ftyp` box (or the WebM / Matroska EBML magic) then deterministic filler. */
export function makeTrailer(id: string, container: 'mp4' | 'webm' | 'mkv', size = 64 * 1024): Buffer {
  const head =
    container === 'mp4'
      ? Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom', 'latin1'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2', 'latin1')])
      : Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);
  const out = Buffer.alloc(size);
  head.copy(out);
  const seed = createHash('sha256').update(`${id}:${container}`).digest();
  for (let i = head.length; i < size; i++) out[i] = seed[i % seed.length]! ^ (i & 0xff);
  return out;
}
