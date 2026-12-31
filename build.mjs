// src/ をまとめて docs/index.html を作る。この 1 ファイルだけで動く。
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const { outputFiles } = await build({
  entryPoints: ['src/main.js'], bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8',
  alias: { jszip: 'jszip/dist/jszip.min.js' }, loader: { '.wasm': 'binary' }, legalComments: 'inline',
  define: { 'import.meta.url': '"https://localhost/"' }, // 埋め込んだ本体を渡すので、この場所は読みに行かない
});
const read = name => readFileSync(name, 'utf8');
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
writeFileSync('docs/index.html', read('src/index.html')
  .replaceAll('<!-- version -->', JSON.parse(read('package.json')).version)
  .replace('<!-- licenses -->', () => escape(read('LICENSE') + '\n\n' + read('THIRD_PARTY_LICENSES.txt')))
  .replace('<!-- script -->', () => '<script>' + outputFiles[0].text.replace(/<\/script/gi, '<\\/script') + '</script>'));
