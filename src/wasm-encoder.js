// ブラウザが webp に書き出せないときだけ使う（libwebp を WebAssembly にしたもの）。
// 本体は HTML に埋め込むので、使うときも通信しない。
import encode, { init } from '@jsquash/webp/encode.js';
import simdWasm from '@jsquash/webp/codec/enc/webp_enc_simd.wasm';
import plainWasm from '@jsquash/webp/codec/enc/webp_enc.wasm';
import { simd } from 'wasm-feature-detect';

let ready;

export async function encodeWithWasm(imageData, quality) {
  ready ||= simd().then(async ok => init(await WebAssembly.compile(ok ? simdWasm : plainWasm)));
  await ready;
  const options = quality === 1 ? { lossless: 1 } : { quality: quality * 100 };
  return new Uint8Array(await encode(imageData, options));
}
