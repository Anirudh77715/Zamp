// Small image helpers with no dependencies: JPEG/PNG size and EXIF orientation, and a PNG encoder
// (used to hand a scanned PDF's embedded page image to OCR).

import zlib from 'node:zlib';
import { crc32 } from './zip.js';

export class ImageError extends Error {}

/** @returns {{ type: 'jpeg'|'png', width, height, orientation, displayWidth, displayHeight }} */
export function imageInfo(buf) {
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47) {
    if (buf.length < 24) throw new ImageError('The PNG file is damaged: it ends before its header.');
    if (buf.subarray(12, 16).toString('latin1') !== 'IHDR') throw new ImageError('The PNG file is damaged (no IHDR header).');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (!width || !height) throw new ImageError('The PNG file reports a zero size.');
    return { type: 'png', width, height, orientation: 1, displayWidth: width, displayHeight: height };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    let orientation = 1;
    let size = null;
    while (p + 4 <= buf.length) {
      if (buf[p] !== 0xff) {
        p++;
        continue;
      }
      const marker = buf[p + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) {
        p += marker === 0xff ? 1 : 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const len = buf.readUInt16BE(p + 2);
      if (len < 2 || p + 2 + len > buf.length) break;
      if (marker === 0xe1 && buf.subarray(p + 4, p + 10).toString('latin1') === 'Exif\0\0') orientation = exifOrientation(buf.subarray(p + 10, p + 2 + len)) || 1;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) size = { height: buf.readUInt16BE(p + 5), width: buf.readUInt16BE(p + 7) };
      p += 2 + len;
    }
    if (!size || !size.width || !size.height) throw new ImageError('The JPEG file is damaged or incomplete (no image size found).');
    const swap = orientation >= 5 && orientation <= 8;
    return { type: 'jpeg', ...size, orientation, displayWidth: swap ? size.height : size.width, displayHeight: swap ? size.width : size.height };
  }
  throw new ImageError('Not a JPEG or PNG image.');
}

function exifOrientation(tiff) {
  if (tiff.length < 8) return null;
  const le = tiff.subarray(0, 2).toString('latin1') === 'II';
  const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > tiff.length) break;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return null;
}

export const ORIENTATION_TEXT = {
  1: 'upright',
  2: 'mirrored',
  3: 'upside down (rotated 180°)',
  4: 'mirrored and upside down',
  5: 'mirrored and rotated 90°',
  6: 'rotated 90° clockwise',
  7: 'mirrored and rotated 90° counter-clockwise',
  8: 'rotated 90° counter-clockwise',
};

/** Encodes 8-bit pixels as PNG. channels: 1 (gray), 3 (RGB) or 4 (RGBA). */
export function encodePng({ width, height, channels, data }) {
  const colorType = { 1: 0, 3: 2, 4: 6 }[channels];
  if (colorType == null) throw new ImageError(`Unsupported channel count ${channels}.`);
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tb));
    return Buffer.concat([len, tb, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
