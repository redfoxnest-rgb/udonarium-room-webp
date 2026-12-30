import { convertRoom } from './convert.js';

const form = document.querySelector('form'), status = document.getElementById('status'), list = document.getElementById('result');
const labels = {
  converted: 'webp に変換', webp: 'もともと webp', animated: '動く画像なのでそのまま', larger: '軽くならないのでそのまま',
  named: 'アプリ付属や URL の画像なのでそのまま', other: '対象外の形式なのでそのまま', failed: '変換できずそのまま',
};
const mb = size => size < 1024 * 1024 ? (size / 1024).toFixed(0) + ' KB' : (size / 1024 / 1024).toFixed(1) + ' MB';
form.addEventListener('submit', async event => {
  event.preventDefault();
  const file = form.querySelector('[type=file]').files[0], button = form.querySelector('button');
  button.disabled = true;
  list.replaceChildren();
  try {
    const { blob, images } = await convertRoom(file, {
      quality: Number(new FormData(form).get('quality')),
      onProgress: (done, total) => status.textContent = `変換中… ${done} / ${total}`,
    });
    for (const [key, label] of Object.entries(labels)) {
      const hits = images.filter(image => image.result === key);
      if (!hits.length) continue;
      const item = document.createElement('li');
      item.textContent = `${label}：${hits.length} 枚` + (key === 'failed' ? `（${hits[0].error}）` : '');
      list.append(item);
    }
    if (!images.some(image => image.result === 'converted')) {
      status.textContent = '変換できる画像がなかったため、保存しませんでした。';
      return;
    }
    status.textContent = `できました。ZIP の大きさ：${mb(file.size)} → ${mb(blob.size)}`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = file.name.replace(/\.zip$/i, '') + '_webp.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } catch (error) {
    status.textContent = '変換できませんでした：' + error.message;
  } finally {
    button.disabled = false;
  }
});

// ページのどこに ZIP を落としても選べるようにする。
for (const type of ['dragover', 'dragleave', 'drop']) document.addEventListener(type, event => {
  event.preventDefault();
  document.body.classList.toggle('over', type === 'dragover');
  if (type === 'drop' && event.dataTransfer.files.length && !form.querySelector('button').disabled) {
    form.querySelector('[type=file]').files = event.dataTransfer.files;
  }
});
