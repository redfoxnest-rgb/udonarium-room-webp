// 部屋データ（ZIP）の画像を webp に変え、画像の番号（中身の SHA-256）への参照もそろえて書き換える。
// 画面を持たない。通信はしない。
import JSZip from 'jszip';
import { encodeWithWasm } from './wasm-encoder.js';

const HASH = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi;
const ascii = (bytes, start, end) => String.fromCharCode(...bytes.subarray(start, end));

// 拡張子は信じず、中身で見分ける。
export function detect(bytes) {
  if (ascii(bytes, 1, 4) === 'PNG') return isAnimatedPng(bytes) ? 'animated' : 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 4) === 'GIF8') return countGifFrames(bytes) > 1 ? 'animated' : 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 0, 2) === 'BM') return 'image/bmp';
  return 'other';
}

function isAnimatedPng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = ascii(bytes, at + 4, at + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}

function countGifFrames(bytes) {
  const palette = flags => flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  const skipBlocks = at => { while (bytes[at]) at += bytes[at] + 1; return at + 1; };
  let frames = 0;
  for (let at = 13 + palette(bytes[10]); at < bytes.length;) {
    if (bytes[at] === 0x21) at = skipBlocks(at + 2);
    else if (bytes[at] === 0x2c) { frames++; at = skipBlocks(at + 11 + palette(bytes[at + 9])); }
    else break;
  }
  return frames;
}

function isLosslessWebp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length;) {
    if (ascii(bytes, at, at + 4) === 'VP8L') return true;
    const size = view.getUint32(at + 4, true);
    at += 8 + size + (size & 1);
  }
  return false;
}

// quality が 1 なら無劣化。ブラウザの機能で書き出せないとき（Safari など）は、同梱の部品で書き出す。
// 書き出せないブラウザはエラーにせず png を返すので、中身を見て判断する。
async function encodeImage(bytes, type, quality) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  const canvas = document.createElement('canvas');
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality));
    if (blob) {
      const out = new Uint8Array(await blob.arrayBuffer());
      if (detect(out) === 'image/webp' && (quality !== 1 || isLosslessWebp(out))) return out;
    }
    return await encodeWithWasm(context.getImageData(0, 0, canvas.width, canvas.height), quality);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0; // 大きな画像が続いても、メモリをすぐ空ける
  }
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @returns {{ blob: Blob, images: { name, before, after, result }[] }}
 * result は converted / webp / animated / named / larger / other / failed
 */
export async function convertRoom(source, { quality = 0.9, onProgress = () => {} } = {}) {
  if (!globalThis.crypto?.subtle) throw new Error('https:// で始まる場所に置いて開いてください');
  const input = await JSZip.loadAsync(source);
  const entries = Object.values(input.files).filter(entry => !entry.dir);
  // XML の名前はツールによって違う（data.xml、with Fly の fly_data.xml など）ので、名前は決めつけない。
  if (!entries.some(entry => /\.xml$/i.test(entry.name))) {
    throw new Error('部屋データの ZIP ではないようです（XML ファイルがありません）');
  }
  const images = [];
  const renamed = new Map(); // 前の番号 → 新しい番号
  const files = new Map();   // 元の名前 → { name, bytes }
  let done = 0;
  for (const entry of entries) {
    onProgress(done++, entries.length);
    const match = entry.name.match(/^(.*?)([^/]*)\.(png|jpe?g|jpe|jfif|pjpeg|pjp|gif|bmp|apng|webp|avif|svgz?|ico|cur)$/i);
    if (!match) continue;
    const bytes = await entry.async('uint8array');
    const image = { name: entry.name, before: bytes.length, after: bytes.length, result: '' };
    images.push(image);
    const type = detect(bytes);
    if (type === 'image/webp') image.result = 'webp';
    else if (type === 'animated' || type === 'other') image.result = type;
    // 番号でない名前は、アプリに最初から入っている画像や URL の画像。名前で参照されるので触らない。
    else if (!/^[0-9a-f]{64}$/i.test(match[2])) image.result = 'named';
    else {
      try {
        const webp = await encodeImage(bytes, type, quality);
        if (webp.length >= bytes.length) { image.result = 'larger'; continue; }
        const id = await sha256(webp);
        renamed.set(match[2].toLowerCase(), id);
        files.set(entry.name, { name: match[1] + id + '.webp', bytes: webp });
        image.after = webp.length;
        image.result = 'converted';
      } catch (error) {
        image.result = 'failed';
        image.error = error.message;
      }
    }
  }

  // 同じ番号が属性・本文・JSON・派生した番号のどこに出てきても、番号の部分だけを置き換える。
  // XML を組み立て直さないので、ほかの文字は 1 つも変わらない。
  const output = new JSZip();
  const options = entry => ({ date: entry.date, compression: 'DEFLATE', compressionOptions: { level: 6 } });
  for (const entry of entries) {
    const converted = files.get(entry.name);
    if (converted) {
      output.file(converted.name, converted.bytes, { date: entry.date, compression: 'STORE' });
    } else if (/\.(xml|json)$/i.test(entry.name)) {
      const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(await entry.async('uint8array'));
      output.file(entry.name, new TextEncoder().encode(text.replace(HASH, id => renamed.get(id.toLowerCase()) || id)), options(entry));
    } else {
      output.file(entry.name, await entry.async('uint8array'), options(entry));
    }
  }
  const blob = await output.generateAsync({ type: 'blob', mimeType: 'application/zip' });
  onProgress(entries.length, entries.length);
  return { blob, images };
}
