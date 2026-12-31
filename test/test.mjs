// docs/index.html をファイルとして開き、画面の操作で変換して確かめる。
// 2 回めは、webp に書き出せないブラウザ（Safari など）の動きをまねて、同梱の部品で変換させる。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import JSZip from 'jszip';
import { chromium } from 'playwright';

const work = mkdtempSync(join(tmpdir(), 'room-webp-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const HASH = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]), result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length, 0); body.copy(result, 4); result.writeUInt32BE(crc32(body), body.length + 4);
  return result;
}
function png(size, animated) { // 左上の 4 分の 1 が透明
  const raw = Buffer.alloc((size * 4 + 1) * size), head = Buffer.alloc(13), actl = Buffer.alloc(8);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (x >= size / 2 || y >= size / 2) raw.set([x * 255 / size, y * 255 / size, 120 + 100 * Math.sin((x + y) / 20), 255], y * (size * 4 + 1) + 1 + x * 4);
  }
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 6, 0, 0, 0], 8); actl.writeUInt32BE(1, 0);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), ...(animated ? [chunk('acTL', actl)] : []),
    chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const gif = frames => Buffer.from('47494638396101000100800000ff0000ffffff' + '2c0000000001000100000202440100'.repeat(frames) + '3b', 'hex');

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
try {
  const images = { big: png(300), apng: png(64, true), moving: gif(2), tiny: gif(1) };
  const maker = await browser.newPage();
  const drawn = type => maker.evaluate(type => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 200 }), c = canvas.getContext('2d');
    for (let i = 0; i < 100; i++) { c.fillStyle = `hsl(${i * 7} 50% 60%)`; c.fillRect(i * 53 % 400, i * 97 % 200, 90, 60); }
    return canvas.toDataURL(type, 0.97).split(',')[1];
  }, type).then(data => Buffer.from(data, 'base64'));
  images.photo = await drawn('image/jpeg');
  images.webp = await drawn('image/webp');
  const id = Object.fromEntries(Object.entries(images).map(([name, bytes]) => [name, sha(bytes)]));
  const names = { big: id.big + '.png', apng: id.apng + '.png', moving: id.moving + '.gif', tiny: id.tiny + '.gif', photo: id.photo + '.jpg', webp: id.webp + '.webp' };
  // 本文・属性・派生した番号・JSON の中、大文字、CDATA、改行や実体参照を混ぜる。
  const texts = {
    'data.xml': `\ufeff<?xml version="1.0" encoding="UTF-8"?>\r\n<room><game-table imageIdentifier="${id.photo}" backgroundImageIdentifier='${id.big}' note="&quot;{&quot;a&quot;:&quot;${id.big}&quot;}&quot;"/>
  <data type="image">${id.big.toUpperCase()}</data><data type="image">${id.apng}</data><data type="image">${id.moving}</data><data type="image">${id.tiny}</data>
  <data type="image">${id.webp}</data><data type="image">builtin_image</data><text><![CDATA[ 改行 & <b> ]]>&#10;😀 ${'a'.repeat(65)}</text></room>`,
    'chat.xml': `<chat-tab-list><chat imageIdentifier="${id.photo}">発言 &amp; 記号</chat></chat-tab-list>`,
    'imagetag.xml': `<image-tag-list><image-tag identifier="imagetag_${id.big}" imageIdentifier="${id.big}" tag="敵"/></image-tag-list>`,
    'media-manifest.json': JSON.stringify({ image: id.photo, audio: sha('audio') }),
  };
  const zip = new JSZip();
  for (const [name, text] of Object.entries(texts)) zip.file(name, text);
  for (const name in images) zip.file(names[name], images[name]);
  zip.file('builtin_image.png', images.big).file(`models/${sha('model')}/形.glb`, 'model');
  const source = join(work, 'room.zip');
  writeFileSync(source, await zip.generateAsync({ type: 'nodebuffer' }));

  async function open(withoutWebp) {
    const page = await browser.newPage(), requests = [], errors = [];
    page.on('request', request => { if (!/^(file|blob|data):/.test(request.url())) requests.push(request.url()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    if (withoutWebp) await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (done) { original.call(this, done, 'image/png'); };
    });
    await page.goto(new URL('../docs/index.html', import.meta.url).href);
    return { page, requests, errors };
  }

  for (const withoutWebp of [false, true]) for (const quality of ['0.9', '1']) {
    const { page, requests, errors } = await open(withoutWebp);
    await page.setInputFiles('input[type=file]', source);
    await page.check(`input[value="${quality}"]`);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button')]);
    assert.equal(download.suggestedFilename(), 'room_webp.zip');
    const after = await JSZip.loadAsync(readFileSync(await download.path()));

    // 画像の対応を data.xml から読み、ほかの文字が 1 つも変わっていないことを見る。
    const map = new Map();
    for (const [name, text] of Object.entries(texts)) {
      const bytes = await after.file(name).async('nodebuffer');
      const result = bytes.toString('utf8');
      assert.equal(result.replace(HASH, '#'), text.replace(/[0-9A-F]{64}/g, value => value.toLowerCase()).replace(HASH, '#'), name);
      const from = text.toLowerCase().match(HASH), to = result.match(HASH);
      from.forEach((value, i) => { assert.ok(!map.has(value) || map.get(value) === to[i]); map.set(value, to[i]); });
    }
    const entries = Object.keys(after.files).filter(name => !after.files[name].dir);
    for (const name of entries) {
      const hash = name.match(/^([0-9a-f]{64})\./)?.[1];
      if (hash) assert.equal(sha(await after.file(name).async('nodebuffer')), hash, 'ファイル名は中身の番号');
    }
    assert.notEqual(map.get(id.big), id.big);
    for (const name of ['apng', 'moving', 'webp']) assert.deepEqual(await after.file(names[name]).async('nodebuffer'), images[name], name + ' はそのまま');
    assert.deepEqual(await after.file('builtin_image.png').async('nodebuffer'), images.big);
    assert.equal(await after.file(`models/${sha('model')}/形.glb`).async('string'), 'model');
    assert.equal(map.get(sha('audio')), sha('audio'));
    assert.equal(entries.length, Object.keys(zip.files).filter(name => !zip.files[name].dir).length);

    // 透明な所が透明のままで、絵の大きさと色が保たれていること。
    const webp = await after.file(map.get(id.big) + '.webp').async('base64');
    const pixels = await maker.evaluate(async data => {
      const image = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)]));
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), c = canvas.getContext('2d');
      c.drawImage(image, 0, 0);
      return { size: [image.width, image.height], clear: c.getImageData(20, 20, 1, 1).data[3], color: [...c.getImageData(240, 180, 1, 1).data] };
    }, webp);
    assert.deepEqual([pixels.size, pixels.clear, pixels.color[3]], [[300, 300], 0, 255]);
    [204, 153, 120 + 100 * Math.sin(21)].forEach((value, i) => assert.ok(Math.abs(pixels.color[i] - value) < 12, '色'));
    assert.deepEqual([requests, errors], [[], []], '外への通信とエラーがない');
    console.log('合格', withoutWebp ? '同梱の部品' : 'ブラウザの機能', quality, await page.locator('#status').textContent());
    await page.close();
  }

  const { page } = await open(false);
  const wrong = join(work, 'wrong.zip');
  writeFileSync(wrong, await new JSZip().file('a.txt', 'a').generateAsync({ type: 'nodebuffer' }));
  await page.setInputFiles('input[type=file]', wrong);
  await page.click('button');
  await page.getByText('部屋データの ZIP ではない').waitFor();
  console.log('合格 部屋データでない ZIP を断る');

  // Udonarium with Fly は、XML の名前が fly_ で始まる。
  const fly = join(work, 'fly.zip'), flyXml = `<room><game-table backgroundImageIdentifier2="${id.big}"/><data name="shadowImageIdentifier" type="image" currentValue="${id.big}"></data></room>`;
  writeFileSync(fly, await new JSZip().file('fly_data.xml', flyXml).file(names.big, images.big).generateAsync({ type: 'nodebuffer' }));
  await page.setInputFiles('input[type=file]', fly);
  const [flyDownload] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('button')]);
  const flyAfter = await JSZip.loadAsync(readFileSync(await flyDownload.path()));
  const flyId = Object.keys(flyAfter.files).find(name => name.endsWith('.webp')).replace('.webp', '');
  assert.equal(await flyAfter.file('fly_data.xml').async('string'), flyXml.replaceAll(id.big, flyId));
  console.log('合格 with Fly の部屋データ');

  // 送る処理が紛れ込んでも、ブラウザが止めること。手元の受け口に何も届かないのを見る。
  const hits = [];
  const server = createServer((request, response) => { hits.push(request.url); response.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await page.evaluate(origin => {
    fetch(origin + '/fetch').catch(() => {});
    navigator.sendBeacon(origin + '/beacon', 'x');
    new Image().src = origin + '/image';
    const form = Object.assign(document.createElement('form'), { action: origin + '/form', method: 'post' });
    document.body.append(form);
    form.submit();
  }, 'http://127.0.0.1:' + server.address().port);
  await page.waitForTimeout(1000);
  server.closeAllConnections();
  server.close();
  assert.deepEqual(hits, [], '外へ送れない');
  console.log('合格 外への送信をブラウザが止める');
} finally {
  await browser.close();
}
