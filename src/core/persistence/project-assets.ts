import { constants as fsConstants } from 'node:fs';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { containsDotGit, isInsideRoot } from '../executor/path-guard.js';
import { writeWorktreeBinaryFile } from './worktree-fs.js';

export type SupportedImageFormat = 'png' | 'jpeg' | 'webp' | 'gif';

export interface InspectedImageInfo {
  format: SupportedImageFormat;
  mimeType: string;
  ext: '.png' | '.jpg' | '.webp' | 'gif' extends string ? '.png' | '.jpg' | '.webp' | '.gif' : never;
  width: number;
  height: number;
  byteSize: number;
  sha256: string;
}

export class AssetValidationError extends Error {
  constructor(
    readonly code:
      | 'INVALID_SOURCE'
      | 'FILE_EMPTY'
      | 'FILE_TOO_LARGE'
      | 'CORRUPT_OR_UNSUPPORTED_IMAGE'
      | 'WRITE_INTERRUPTED'
      | 'SANITIZE_FAILED'
      | 'UNSUPPORTED_PUBLIC_DERIVATIVE'
      | 'PIXEL_SAMPLING_UNSUPPORTED',
    message: string,
  ) {
    super(message);
    this.name = 'AssetValidationError';
  }
}

export const MAX_SPEC_DOC_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SITE_TEXT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_ASSET_BYTES = 10 * 1024 * 1024;

const BINARY_MEDIA_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.avif',
  '.woff',
  '.woff2',
]);

/**
 * R02：全链路按文件用途统一的体积上限策略（单一事实源）：
 * - 需求规格文档（docs/requirements/*）：2 MiB
 * - 受支持图片与字体静态媒体（仅按扩展名 BINARY_MEDIA_EXTS 判定，目录名称不得提升普通文本限额）：10 MiB
 * - 站点网页文本与脚本样式文件（HTML / CSS / JS / JSON / SVG / TXT / LICENSE 等，含 assets/published/* 下的文本文件）：4 MiB
 */
export function resolveSitePurposeMaxBytes(relPath: string): number {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (norm.startsWith('docs/requirements/')) {
    return MAX_SPEC_DOC_FILE_BYTES;
  }
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
  if (BINARY_MEDIA_EXTS.has(ext)) {
    return MAX_IMAGE_ASSET_BYTES;
  }
  return MAX_SITE_TEXT_FILE_BYTES;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sha256Hex(buf: Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function inspectPng(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    if (offset + 12 + length > buf.length) return null; // 截断损坏
    const chunkTypeAndData = buf.subarray(offset + 4, offset + 8 + length);
    const expectedCrc = buf.readUInt32BE(offset + 8 + length);
    if (crc32(chunkTypeAndData) !== expectedCrc) return null; // CRC 损坏

    if (type === 'IHDR') {
      if (sawIhdr || length !== 13) return null;
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      if (width <= 0 || height <= 0 || width > 20000 || height > 20000) return null;
      sawIhdr = true;
    } else if (type === 'IDAT') {
      if (!sawIhdr) return null;
      sawIdat = true;
    } else if (type === 'IEND') {
      if (!sawIhdr || !sawIdat || length !== 0) return null;
      sawIend = true;
      offset += 12;
      break;
    }
    offset += 12 + length;
  }

  if (!sawIhdr || !sawIdat || !sawIend) return null;
  return { width, height };
}

function inspectJpeg(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 20 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  // 校验末尾含 EOI (FF D9)，拦截截断损坏图
  let hasEoi = false;
  for (let i = buf.length - 2; i >= Math.max(2, buf.length - 64); i--) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
      hasEoi = true;
      break;
    }
  }
  if (!hasEoi) return null;

  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) return null;
    const marker = buf[offset]!;
    offset++;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > buf.length) return null;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) return null;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 7) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    offset += segLen;
  }
  return null;
}

function inspectGif(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 14) return null;
  const header = buf.subarray(0, 6).toString('ascii');
  if (header !== 'GIF87a' && header !== 'GIF89a') return null;
  if (buf[buf.length - 1] !== 0x3b) return null; // GIF trailer ';'
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function inspectWebp(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return null;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null;
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 > buf.length) return null;
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8 ' && buf.length >= 30) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const b0 = buf[21]!;
    const b1 = buf[22]!;
    const b2 = buf[23]!;
    const b3 = buf[24]!;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

/**
 * 真实二进制图像头部、尺寸与完整性校验（A2 · APP-07 / APP-08）：
 * 拒绝伪装扩展名、零字节、超限或半截损坏图片。
 */
export function inspectImageBuffer(buf: Buffer): InspectedImageInfo {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new AssetValidationError('FILE_EMPTY', '图片文件为空（0 字节），已拒绝导入。');
  }
  if (buf.length > MAX_IMAGE_ASSET_BYTES) {
    throw new AssetValidationError('FILE_TOO_LARGE', '单张图片超出 10 MB 大小上限，请压缩后再导入。');
  }

  const png = inspectPng(buf);
  if (png) {
    return {
      format: 'png',
      mimeType: 'image/png',
      ext: '.png',
      width: png.width,
      height: png.height,
      byteSize: buf.length,
      sha256: sha256Hex(buf),
    };
  }

  const jpeg = inspectJpeg(buf);
  if (jpeg) {
    return {
      format: 'jpeg',
      mimeType: 'image/jpeg',
      ext: '.jpg',
      width: jpeg.width,
      height: jpeg.height,
      byteSize: buf.length,
      sha256: sha256Hex(buf),
    };
  }

  const webp = inspectWebp(buf);
  if (webp) {
    return {
      format: 'webp',
      mimeType: 'image/webp',
      ext: '.webp',
      width: webp.width,
      height: webp.height,
      byteSize: buf.length,
      sha256: sha256Hex(buf),
    };
  }

  const gif = inspectGif(buf);
  if (gif) {
    return {
      format: 'gif',
      mimeType: 'image/gif',
      ext: '.gif',
      width: gif.width,
      height: gif.height,
      byteSize: buf.length,
      sha256: sha256Hex(buf),
    };
  }

  throw new AssetValidationError(
    'CORRUPT_OR_UNSUPPORTED_IMAGE',
    '文件已损坏或不是受支持的真实图片格式（仅支持有效的 PNG、JPEG、WebP、GIF）。',
  );
}

/**
 * 生产公开资源脱敏派生（A2 / A4 · APP-39）：
 * 为获准公开的图片剥离 PNG 文本块（tEXt/zTXt/iTXt/eXIf/tIME）或 JPEG EXIF/COM 隐私注释块，
 * 并附加确定性公开副本标记块，确保原件私有元数据与原图指纹不随公开包外泄。
 */
export function buildSanitizedPublicImageBuffer(original: Buffer, format: SupportedImageFormat): Buffer {
  if (format === 'png') {
    const outParts: Buffer[] = [Buffer.from(PNG_SIG)];
    let offset = 8;
    const stripTypes = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);
    while (offset + 12 <= original.length) {
      const length = original.readUInt32BE(offset);
      const type = original.subarray(offset + 4, offset + 8).toString('ascii');
      const fullChunk = original.subarray(offset, offset + 12 + length);
      if (type === 'IEND') {
        // 写入固定公开派生标识块（零个人隐私），使公开派生与原图指纹严格分离
        const pubText = Buffer.from('Software\0AISS-Public-Asset', 'ascii');
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(pubText.length, 0);
        const typeBuf = Buffer.from('tEXt', 'ascii');
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, pubText])), 0);
        outParts.push(lenBuf, typeBuf, pubText, crcBuf);
        outParts.push(Buffer.from(fullChunk));
        break;
      }
      if (!stripTypes.has(type)) {
        outParts.push(Buffer.from(fullChunk));
      }
      offset += 12 + length;
    }
    return Buffer.concat(outParts);
  }

  if (format === 'jpeg' && original.length >= 4 && original[0] === 0xff && original[1] === 0xd8) {
    const outParts: Buffer[] = [Buffer.from([0xff, 0xd8])];
    let offset = 2;
    while (offset + 2 <= original.length) {
      if (original[offset] !== 0xff) {
        outParts.push(Buffer.from(original.subarray(offset)));
        break;
      }
      const markerStart = offset;
      while (offset < original.length && original[offset] === 0xff) offset++;
      if (offset >= original.length) break;
      const marker = original[offset]!;
      offset++;
      if (marker === 0xd9) {
        outParts.push(Buffer.from([0xff, 0xd9]));
        break;
      }
      if (marker === 0xda) {
        // 写入固定无隐私公开派生注释段，保证 JPEG 公开派生与原图指纹严格分离
        const pubCom = Buffer.from('AISS-Public-Asset', 'ascii');
        const comSeg = Buffer.alloc(4 + pubCom.length);
        comSeg[0] = 0xff;
        comSeg[1] = 0xfe;
        comSeg.writeUInt16BE(2 + pubCom.length, 2);
        pubCom.copy(comSeg, 4);
        outParts.push(comSeg);
        outParts.push(Buffer.from(original.subarray(markerStart)));
        break;
      }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        outParts.push(Buffer.from(original.subarray(markerStart, offset)));
        continue;
      }
      const segLen = original.readUInt16BE(offset);
      // 剥离 APP1 (EXIF, 0xE1..0xEF 除 APP0 JFIF 0xE0) 与 COM (0xFE)
      const isPrivateMeta = marker === 0xfe || (marker >= 0xe1 && marker <= 0xef);
      if (!isPrivateMeta) {
        outParts.push(Buffer.from(original.subarray(markerStart, offset + segLen)));
      }
      offset += segLen;
    }
    return Buffer.concat(outParts);
  }

  if (format === 'webp' && original.length >= 16 && original.subarray(0, 4).toString('ascii') === 'RIFF' && original.subarray(8, 12).toString('ascii') === 'WEBP') {
    const keptChunks: Buffer[] = [];
    let offset = 12;
    const declaredEnd = Math.min(original.length, 8 + original.readUInt32LE(4));
    while (offset + 8 <= declaredEnd) {
      const fourCc = original.subarray(offset, offset + 4).toString('ascii');
      const chunkLen = original.readUInt32LE(offset + 4);
      const paddedLen = chunkLen + (chunkLen % 2);
      if (offset + 8 + chunkLen > original.length) break;
      // 剥离 EXIF、XMP 与旧 AISS 块，杜绝相机隐私元数据随公开包外泄
      if (fourCc !== 'EXIF' && fourCc !== 'XMP ' && fourCc !== 'AISS') {
        const chunkCopy = Buffer.from(original.subarray(offset, Math.min(original.length, offset + 8 + paddedLen)));
        if (fourCc === 'VP8X' && chunkCopy.length >= 12) {
          // 清除 VP8X flags 中的 EXIF (bit 3 = 0x08) 与 XMP (bit 2 = 0x04) 标志位
          chunkCopy[8] = chunkCopy[8]! & ~0x0c;
        }
        if (chunkCopy.length < 8 + paddedLen) {
          keptChunks.push(Buffer.concat([chunkCopy, Buffer.alloc(8 + paddedLen - chunkCopy.length)]));
        } else {
          keptChunks.push(chunkCopy);
        }
      }
      offset += 8 + paddedLen;
    }
    const markerPayload = Buffer.from('AISS-Public-Asset!', 'ascii'); // 18 bytes (even)
    const markerHeader = Buffer.alloc(8);
    markerHeader.write('AISS', 0, 'ascii');
    markerHeader.writeUInt32LE(markerPayload.length, 4);
    keptChunks.push(markerHeader, markerPayload);

    const bodyBuf = Buffer.concat([Buffer.from('WEBP', 'ascii'), ...keptChunks]);
    const riffHeader = Buffer.alloc(8);
    riffHeader.write('RIFF', 0, 'ascii');
    riffHeader.writeUInt32LE(bodyBuf.length, 4);
    const derivedWebp = Buffer.concat([riffHeader, bodyBuf]);
    if (sha256Hex(derivedWebp) === sha256Hex(original)) {
      throw new AssetValidationError('SANITIZE_FAILED', 'WebP 公开派生指纹未能与原件隔离，已拒绝公开。');
    }
    return derivedWebp;
  }

  if (
    format === 'gif' &&
    original.length >= 14 &&
    (original.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      original.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    const outParts: Buffer[] = [Buffer.from('GIF89a', 'ascii'), Buffer.from(original.subarray(6, 13))];
    const packed = original[10]!;
    let offset = 13;
    if ((packed & 0x80) !== 0) {
      const gctBytes = 3 * (1 << ((packed & 0x07) + 1));
      if (offset + gctBytes <= original.length) {
        outParts.push(Buffer.from(original.subarray(offset, offset + gctBytes)));
        offset += gctBytes;
      }
    }

    const skipSubBlocks = (pos: number): number => {
      let cur = pos;
      while (cur < original.length) {
        const subLen = original[cur]!;
        cur += 1;
        if (subLen === 0) break;
        cur += subLen;
      }
      return Math.min(cur, original.length);
    };

    while (offset < original.length) {
      const introducer = original[offset]!;
      if (introducer === 0x3b) {
        break;
      }
      if (introducer === 0x21 && offset + 2 <= original.length) {
        const label = original[offset + 1]!;
        const blockEnd = skipSubBlocks(offset + 2);
        // 剥离 GIF Comment Extension (0xFE) 及非动画循环的 Application Extension（如 XMP 隐私块）
        let keepExt = label !== 0xfe;
        if (label === 0xff) {
          const appHeader = original.subarray(offset + 3, Math.min(original.length, offset + 14)).toString('ascii');
          keepExt = appHeader === 'NETSCAPE2.0' || appHeader === 'ANIMEXTS1.0';
        }
        if (keepExt) {
          outParts.push(Buffer.from(original.subarray(offset, blockEnd)));
        }
        offset = blockEnd;
        continue;
      }
      if (introducer === 0x2c && offset + 10 <= original.length) {
        const localPacked = original[offset + 9]!;
        let cur = offset + 10;
        if ((localPacked & 0x80) !== 0) {
          cur += 3 * (1 << ((localPacked & 0x07) + 1));
        }
        if (cur < original.length) {
          cur += 1; // LZW minimum code size
          cur = skipSubBlocks(cur);
        }
        outParts.push(Buffer.from(original.subarray(offset, Math.min(original.length, cur))));
        offset = cur;
        continue;
      }
      // 未知尾随字节停止复制，避免夹带尾部私密注释
      break;
    }

    const commentText = Buffer.from('AISS-Public-Asset', 'ascii');
    const commentExt = Buffer.concat([
      Buffer.from([0x21, 0xfe, commentText.length]),
      commentText,
      Buffer.from([0x00, 0x3b]),
    ]);
    outParts.push(commentExt);
    const derivedGif = Buffer.concat(outParts);
    if (sha256Hex(derivedGif) === sha256Hex(original)) {
      throw new AssetValidationError('SANITIZE_FAILED', 'GIF 公开派生指纹未能与原件隔离，已拒绝公开。');
    }
    return derivedGif;
  }

  throw new AssetValidationError(
    'UNSUPPORTED_PUBLIC_DERIVATIVE',
    `不支持为该图片格式生成安全脱敏的公开派生副本（${format}），已拒绝直接外发原件。`,
  );
}

export interface RegionVisualSample {
  /** 实测圈选区内像素占比最高的真实主色（必然来自图像真实像素桶） */
  measuredDominantHex: string;
  /** 实测圈选区内第二真实颜色（纯单色图像无第二实测色时严格为 null，绝不填入图像中不存在的颜色） */
  measuredSecondaryHex: string | null;
  /** 实测圈选区内不同量化色桶数量 */
  measuredDistinctColorCount: number;
  /** 基于实测明暗度派生的设计建议强调色（明确作为建议值与实测像素分列） */
  recommendedAccentHex: string;
  /** 基于 WCAG 可读对比度派生的设计建议正文色（明确作为建议值与实测像素分列） */
  recommendedTextHex: string;
  lightnessRatio: number;
  whitespaceRatio: number;
  mode: 'light' | 'dark';
  croppedAspectRatio: number;
  sampledFormat: 'png';
  sampledPixelCount: number;
  cropPixelBounds: { x: number; y: number; width: number; height: number };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 纯 Node 零依赖参考截图局部区域采样器（A2.1b 消化链路 2 · APP-20）：
 * - 对标准 8-bit RGB/RGBA PNG 真实解压扫描线并按用户圈选的 `cropBox` 提取真实主背景色、强调色、明暗度与留白占比；
 * - 对其他图片格式回退至图像尺寸与字节分布确定性采样。
 */
export function sampleImageRegionVisuals(
  buf: Buffer,
  cropBox: { xRatio: number; yRatio: number; widthRatio: number; heightRatio: number },
): RegionVisualSample {
  const info = inspectImageBuffer(buf);
  const x0 = Math.max(0, Math.min(0.9999, cropBox.xRatio));
  const y0 = Math.max(0, Math.min(0.9999, cropBox.yRatio));
  const wR = Math.max(0.0001, Math.min(1 - x0, cropBox.widthRatio));
  const hR = Math.max(0.0001, Math.min(1 - y0, cropBox.heightRatio));
  const croppedAspectRatio = Number(((info.width * wR) / Math.max(0.0001, info.height * hR)).toFixed(2));

  if (info.format === 'png') {
    let offset = 8;
    let bitDepth = 8;
    let colorType = 2;
    let interlace = 0;
    let palette: Buffer | null = null;
    const idatChunks: Buffer[] = [];
    while (offset + 12 <= buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      const data = buf.subarray(offset + 8, offset + 8 + len);
      if (type === 'IHDR') {
        bitDepth = data[8]!;
        colorType = data[9]!;
        interlace = data[12] ?? 0;
      } else if (type === 'PLTE') {
        palette = data;
      } else if (type === 'IDAT') {
        idatChunks.push(data);
      } else if (type === 'IEND') {
        break;
      }
      offset += 12 + len;
    }

    const channelsByColorType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const bpp = channelsByColorType[colorType];
    if (interlace === 0 && bitDepth === 8 && bpp !== undefined && idatChunks.length > 0 && (colorType !== 3 || palette !== null)) {
      let raw: Buffer;
      try {
        raw = zlib.inflateSync(Buffer.concat(idatChunks));
      } catch {
        throw new AssetValidationError(
          'CORRUPT_OR_UNSUPPORTED_IMAGE',
          'PNG 压缩像素流损坏，无法完成真实逐像素解码。',
        );
      }
      const stride = info.width * bpp;
      if (raw.length < (stride + 1) * info.height) {
        throw new AssetValidationError(
          'CORRUPT_OR_UNSUPPORTED_IMAGE',
          'PNG 扫描线字节长度不足，图像数据已截断。',
        );
      }

      const recon = new Uint8Array(info.height * stride);
      for (let y = 0; y < info.height; y++) {
        const filter = raw[y * (stride + 1)]!;
        if (filter > 4) {
          throw new AssetValidationError(
            'CORRUPT_OR_UNSUPPORTED_IMAGE',
            `PNG 第 ${y} 行扫描线滤波类型非法（filter=${filter}，标准仅允许 0..4），拒绝返回伪造采样结果。`,
          );
        }
        const rowIn = y * (stride + 1) + 1;
        const rowOut = y * stride;
        const prevOut = (y - 1) * stride;
        for (let i = 0; i < stride; i++) {
          const x = raw[rowIn + i]!;
          const a = i >= bpp ? recon[rowOut + i - bpp]! : 0;
          const b = y > 0 ? recon[prevOut + i]! : 0;
          const c = y > 0 && i >= bpp ? recon[prevOut + i - bpp]! : 0;
          let val = x;
          if (filter === 1) val = (x + a) & 0xff;
          else if (filter === 2) val = (x + b) & 0xff;
          else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
          else if (filter === 4) val = (x + paethPredictor(a, b, c)) & 0xff;
          recon[rowOut + i] = val;
        }
      }

      const pxStart = Math.min(
        info.width - 1,
        Math.max(0, Math.floor(Math.round(x0 * info.width * 1e6) / 1e6)),
      );
      const pxEnd = Math.max(
        pxStart + 1,
        Math.min(info.width, Math.ceil(Math.round((x0 + wR) * info.width * 1e6) / 1e6)),
      );
      const pyStart = Math.min(
        info.height - 1,
        Math.max(0, Math.floor(Math.round(y0 * info.height * 1e6) / 1e6)),
      );
      const pyEnd = Math.max(
        pyStart + 1,
        Math.min(info.height, Math.ceil(Math.round((y0 + hR) * info.height * 1e6) / 1e6)),
      );

      const buckets = new Map<string, { count: number; r: number; g: number; b: number; sat: number; lum: number }>();
      let totalPixels = 0;
      let lumSum = 0;

      for (let py = pyStart; py < pyEnd; py++) {
        for (let px = pxStart; px < pxEnd; px++) {
          const idx = py * stride + px * bpp;
          let r = 0;
          let g = 0;
          let b = 0;
          if (colorType === 0 || colorType === 4) {
            r = g = b = recon[idx]!;
          } else if (colorType === 3 && palette) {
            const pIdx = recon[idx]! * 3;
            if (pIdx + 2 >= palette.length) {
              throw new AssetValidationError(
                'CORRUPT_OR_UNSUPPORTED_IMAGE',
                'PNG 调色板索引越界，拒绝返回不可靠像素结果。',
              );
            }
            r = palette[pIdx]!;
            g = palette[pIdx + 1]!;
            b = palette[pIdx + 2]!;
          } else {
            r = recon[idx]!;
            g = recon[idx + 1]!;
            b = recon[idx + 2]!;
          }
          const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
          const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
          const prev = buckets.get(key);
          if (prev) {
            prev.count += 1;
            prev.r += r;
            prev.g += g;
            prev.b += b;
          } else {
            buckets.set(key, { count: 1, r, g, b, sat, lum });
          }
          totalPixels += 1;
          lumSum += lum;
        }
      }

      if (totalPixels > 0 && buckets.size > 0) {
        const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
        const topBg = sorted[0]!;
        const bgR = topBg.r / topBg.count;
        const bgG = topBg.g / topBg.count;
        const bgB = topBg.b / topBg.count;
        const measuredDominantHex = rgbToHex(bgR, bgG, bgB);
        const whitespaceRatio = Number((topBg.count / totalPixels).toFixed(2));
        const lightnessRatio = Number((lumSum / totalPixels).toFixed(2));
        const mode: 'light' | 'dark' = lightnessRatio >= 0.45 ? 'light' : 'dark';

        const secondaryBucket =
          [...buckets.values()]
            .filter((b) => b !== topBg)
            .sort((a, b) => b.sat * Math.sqrt(b.count) - a.sat * Math.sqrt(a.count))[0] ?? null;
        const measuredSecondaryHex = secondaryBucket
          ? rgbToHex(
              secondaryBucket.r / secondaryBucket.count,
              secondaryBucket.g / secondaryBucket.count,
              secondaryBucket.b / secondaryBucket.count,
            )
          : null;
        const recommendedAccentHex =
          measuredSecondaryHex ?? (mode === 'light' ? '#2F5C49' : '#D4A373');
        const recommendedTextHex = mode === 'light' ? '#1F2328' : '#F9FAFB';

        return {
          measuredDominantHex,
          measuredSecondaryHex,
          measuredDistinctColorCount: buckets.size,
          recommendedAccentHex,
          recommendedTextHex,
          lightnessRatio,
          whitespaceRatio,
          mode,
          croppedAspectRatio,
          sampledFormat: 'png',
          sampledPixelCount: totalPixels,
          cropPixelBounds: {
            x: pxStart,
            y: pyStart,
            width: pxEnd - pxStart,
            height: pyEnd - pyStart,
          },
        };
      }
    }
  }

  throw new AssetValidationError(
    'PIXEL_SAMPLING_UNSUPPORTED',
    `当前纯本地像素采样器无法对该图片（格式：${info.format.toUpperCase()}）执行真实逐像素解码，系统拒绝使用哈希估算伪造留白或配色比例；请上传标准 8-bit PNG 参考截图，或改用文字设计原则试排。`,
  );
}

/**
 * 从外部来源安全读取用户选定的图片文件（拒绝符号链接、FIFO、非普通文件）。
 */
export async function readExternalImageSafely(sourceAbsPath: string): Promise<{
  buffer: Buffer;
  originalFilename: string;
  inspected: InspectedImageInfo;
}> {
  if (!sourceAbsPath || !path.isAbsolute(sourceAbsPath) || sourceAbsPath.includes('\0')) {
    throw new AssetValidationError('INVALID_SOURCE', '图片文件路径无效。');
  }
  let preSt;
  try {
    preSt = await fs.lstat(sourceAbsPath);
  } catch {
    throw new AssetValidationError('INVALID_SOURCE', '找不到选定的图片文件（可能已被移动或无访问权限）。');
  }
  if (preSt.isSymbolicLink() || !preSt.isFile()) {
    throw new AssetValidationError('INVALID_SOURCE', '拒绝导入符号链接或非普通图片文件。');
  }

  let fh: fs.FileHandle | undefined;
  let buffer: Buffer;
  try {
    fh = await fs.open(
      sourceAbsPath,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0),
    );
    const st = await fh.stat();
    if (!st.isFile()) {
      throw new AssetValidationError('INVALID_SOURCE', '拒绝导入非普通图片文件。');
    }
    if (st.size === 0) {
      throw new AssetValidationError('FILE_EMPTY', '图片文件为空（0 字节），已拒绝导入。');
    }
    if (st.size > MAX_IMAGE_ASSET_BYTES) {
      throw new AssetValidationError('FILE_TOO_LARGE', '图片文件超过 10 MB 上限，已拒绝导入。');
    }
    buffer = await fh.readFile();
  } finally {
    await fh?.close().catch(() => undefined);
  }

  const inspected = inspectImageBuffer(buffer);
  return {
    buffer,
    originalFilename: path.basename(sourceAbsPath),
    inspected,
  };
}

/**
 * 将原件原子保存至 `<projectRoot>/.studio/assets/originals/<assetId><ext>`（A2 · APP-07 / APP-08）：
 * 保存后完全独立于外部下载目录；支持 `signal` 模拟或响应中断并确保半成品不残留。
 */
export async function persistOriginalAssetFile(opts: {
  projectRoot: string;
  assetId: string;
  ext: '.png' | '.jpg' | '.webp' | '.gif';
  buffer: Buffer;
  signal?: AbortSignal;
  simulateInterruptBeforeCommit?: boolean;
}): Promise<{ storedRelPath: string; sha256: string }> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.assetId)) {
    throw new AssetValidationError('INVALID_SOURCE', `非法的素材标识：${opts.assetId}`);
  }
  const realRoot = await fs.realpath(opts.projectRoot);
  if (containsDotGit(realRoot)) {
    throw new AssetValidationError('INVALID_SOURCE', '非法的项目根目录。');
  }
  if (opts.signal?.aborted || opts.simulateInterruptBeforeCommit) {
    throw new AssetValidationError('WRITE_INTERRUPTED', '图片写入在提交前被中断，原素材库保持完整未受影响。');
  }
  const fileName = `${opts.assetId}${opts.ext}`;
  const storedRelPath = `.studio/assets/originals/${fileName}`;
  const targetAbs = path.join(realRoot, '.studio', 'assets', 'originals', fileName);
  await writeWorktreeBinaryFile(targetAbs, opts.buffer, {
    allowedRoots: [realRoot],
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  return {
    storedRelPath,
    sha256: sha256Hex(opts.buffer),
  };
}

/**
 * 从项目独立原件库读取图片字节（即使最初导入时的外部来源文件已被移走或删除，仍 100% 可读）。
 */
export async function readStoredOriginalAssetBuffer(
  projectRoot: string,
  assetId: string,
  ext: '.png' | '.jpg' | '.webp' | '.gif',
): Promise<Buffer | null> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(assetId)) return null;
  let realRoot: string;
  try {
    realRoot = await fs.realpath(projectRoot);
  } catch {
    return null;
  }
  const targetAbs = path.join(realRoot, '.studio', 'assets', 'originals', `${assetId}${ext}`);
  if (!isInsideRoot(targetAbs, realRoot) || containsDotGit(targetAbs)) return null;
  try {
    const st = await fs.lstat(targetAbs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_IMAGE_ASSET_BYTES) return null;
    return await fs.readFile(targetAbs);
  } catch {
    return null;
  }
}

export async function removeStoredAssetFiles(
  projectRoot: string,
  assetId: string,
  ext: '.png' | '.jpg' | '.webp' | '.gif',
): Promise<void> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(assetId)) return;
  const realRoot = await fs.realpath(projectRoot);
  // B06：仅清理 .studio/assets/originals 下的内部持久原件，绝不绕过 generatedFileDigests 直接删除工作区 assets/published/*
  const rel = path.join('.studio', 'assets', 'originals', `${assetId}${ext}`);
  const targetAbs = path.join(realRoot, rel);
  if (isInsideRoot(targetAbs, realRoot) && !containsDotGit(targetAbs)) {
    const st = await fs.lstat(targetAbs).catch(() => null);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      await fs.unlink(targetAbs).catch(() => undefined);
    }
  }
}

/**
 * 将获准公开的图片脱敏派生写入站点目录 `assets/published/<assetId><ext>`（供预览与已授权提交使用）。
 */
export async function materializePublishedAssetFile(opts: {
  targetRoot: string;
  assetId: string;
  ext: '.png' | '.jpg' | '.webp' | '.gif';
  format: SupportedImageFormat;
  originalBuffer: Buffer;
}): Promise<{ publicRelPath: string; publicBuffer: Buffer; publicSha256: string }> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.assetId)) {
    throw new AssetValidationError('INVALID_SOURCE', `非法的公开素材标识：${opts.assetId}`);
  }
  const realRoot = await fs.realpath(opts.targetRoot);
  const publicBuffer = buildSanitizedPublicImageBuffer(opts.originalBuffer, opts.format);
  const publicRelPath = `assets/published/${opts.assetId}${opts.ext}`;
  const targetAbs = path.join(realRoot, 'assets', 'published', `${opts.assetId}${opts.ext}`);
  await writeWorktreeBinaryFile(targetAbs, publicBuffer, { allowedRoots: [realRoot] });
  return {
    publicRelPath,
    publicBuffer,
    publicSha256: sha256Hex(publicBuffer),
  };
}

/**
 * 将用户在「我的灵感库」上传的参考截图安全保存到 userData/inspiration-assets/（无打开项目时也可用）。
 */
export async function persistGlobalInspirationAssetFile(opts: {
  dataDir: string;
  assetId: string;
  ext: '.png' | '.jpg' | '.webp' | '.gif';
  buffer: Buffer;
}): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.assetId)) {
    throw new AssetValidationError('INVALID_SOURCE', `非法的灵感参考图标识：${opts.assetId}`);
  }
  await fs.mkdir(opts.dataDir, { recursive: true });
  const realDataDir = await fs.realpath(opts.dataDir);
  const targetAbs = path.join(realDataDir, 'inspiration-assets', `${opts.assetId}${opts.ext}`);
  await writeWorktreeBinaryFile(targetAbs, opts.buffer, { allowedRoots: [realDataDir] });
  return targetAbs;
}

export async function readGlobalInspirationAssetBuffer(
  dataDir: string,
  assetId: string,
  ext: '.png' | '.jpg' | '.webp' | '.gif',
): Promise<Buffer | null> {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(assetId)) return null;
  let realDataDir: string;
  try {
    realDataDir = await fs.realpath(dataDir);
  } catch {
    return null;
  }
  const targetAbs = path.join(realDataDir, 'inspiration-assets', `${assetId}${ext}`);
  if (!isInsideRoot(targetAbs, realDataDir)) return null;
  try {
    const st = await fs.lstat(targetAbs);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_IMAGE_ASSET_BYTES) return null;
    return await fs.readFile(targetAbs);
  } catch {
    return null;
  }
}
