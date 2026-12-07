import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

/** The model image store takes exactly this media type and byte cap. */
export const CHANNEL_IMAGE_BYTES = 262_144;
const MAX_SIDE = 2048;

interface Raster { width: number; height: number; data: Buffer }

/**
 * Phone cameras send JPEG or PNG. The model gateway only accepts PNG under 256 KiB,
 * so decode, downscale and re-encode here instead of loosening that contract.
 */
export function channelImageToPng(bytes: Uint8Array, name: string): { dataBase64: string; sha256: string; name: string } {
  const raster = decode(bytes);
  const scaled = fit(raster, MAX_SIDE);
  for (let attempt = 0; attempt < 8; attempt++) {
    const encoded = PNG.sync.write(toPng(scaled));
    if (encoded.length <= CHANNEL_IMAGE_BYTES) {
      return { dataBase64: encoded.toString('base64'),
        sha256: createHash('sha256').update(encoded).digest('hex'), name };
    }
    const next = scale(scaled, 0.78);
    if (next.width === scaled.width && next.height === scaled.height) break;
    scaled.width = next.width; scaled.height = next.height; scaled.data = next.data;
  }
  throw new Error('图片压缩后仍超出大小限制。');
}

function decode(bytes: Uint8Array): Raster {
  const signature = bytes.subarray(0, 8);
  if (signature[0] === 0x89 && signature[1] === 0x50 && signature[2] === 0x4e && signature[3] === 0x47) {
    const png = PNG.sync.read(Buffer.from(bytes));
    return { width: png.width, height: png.height, data: Buffer.from(png.data) };
  }
  if (signature[0] === 0xff && signature[1] === 0xd8) {
    const decoded = jpeg.decode(Buffer.from(bytes), { useTArray: true, formatAsRGBA: true });
    return { width: decoded.width, height: decoded.height, data: Buffer.from(decoded.data) };
  }
  throw new Error('这张图片不是 PNG 或 JPEG，暂时读不了。');
}

function toPng(raster: Raster): PNG {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data = raster.data;
  return png;
}

function fit(raster: Raster, maxSide: number): Raster {
  const longest = Math.max(raster.width, raster.height);
  return longest <= maxSide ? raster : scale(raster, maxSide / longest);
}

/** Box filter; phone photos are large enough that point sampling would alias badly. */
function scale(raster: Raster, ratio: number): Raster {
  const width = Math.max(1, Math.round(raster.width * ratio));
  const height = Math.max(1, Math.round(raster.height * ratio));
  if (width === raster.width && height === raster.height) return raster;
  const data = Buffer.alloc(width * height * 4);
  const xStep = raster.width / width, yStep = raster.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * yStep), y1 = Math.min(raster.height, Math.max(y0 + 1, Math.ceil((y + 1) * yStep)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * xStep), x1 = Math.min(raster.width, Math.max(x0 + 1, Math.ceil((x + 1) * xStep)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) {
        const offset = (sy * raster.width + sx) * 4;
        r += raster.data[offset]!; g += raster.data[offset + 1]!; b += raster.data[offset + 2]!;
        a += raster.data[offset + 3]!; count++;
      }
      const offset = (y * width + x) * 4;
      data[offset] = Math.round(r / count); data[offset + 1] = Math.round(g / count);
      data[offset + 2] = Math.round(b / count); data[offset + 3] = Math.round(a / count);
    }
  }
  return { width, height, data };
}
