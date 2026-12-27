import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs';
const list = document.querySelector('#files');
const empty = document.querySelector('#empty');
const preview = document.querySelector('#preview');
const printReview = document.querySelector('#print-review');
const documents = new Map();
let batch = null;
let printing = false;
let saving = false;
let pendingPrint = null;

async function loadPdfJs(doc) {
  if (!doc.pdfjs) {
    const data = await window.pdfApp.read(doc.path);
    doc.pdfjs = await pdfjsLib.getDocument({ data }).promise;
    doc.pages = doc.pdfjs.numPages;
  }
  return doc.pdfjs;
}

async function rasterize(doc) {
  if (doc.rasterPages) return doc.rasterPages;
  const pdf = await loadPdfJs(doc);
  const pages = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const pdfPage = await pdf.getPage(number);
    const natural = pdfPage.getViewport({ scale: 1 });
    const rotate = natural.width > natural.height ? (pdfPage.rotate + 90) % 360 : pdfPage.rotate;
    const viewport = pdfPage.getViewport({ scale: 2, rotation: rotate });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport, background: 'rgb(255,255,255)' }).promise;
    pages.push(canvas.toDataURL('image/jpeg', 0.94));
    canvas.width = 0; canvas.height = 0;
  }
  doc.rasterPages = pages;
  return pages;
}

async function prepareCombined(paths) {
  const items = [];
  for (const filePath of paths) {
    items.push({ path: filePath });
  }
  return window.pdfApp.prepareBatch(items);
}

function draw() {
  list.replaceChildren(); empty.hidden = documents.size > 0;
  const printButton = document.querySelector('#print-all');
  const signature = JSON.stringify([...documents.keys()]);
  if (batch && batch.signature !== signature) batch = null;
  printButton.disabled = documents.size === 0 || printing;
  const printOdd = document.querySelector('#print-odd').checked;
  printButton.textContent = printing ? '正在准备打印…' : printOdd ? '打印奇数页' : '打印偶数页';
  const duplexButton = document.querySelector('#print-duplex');
  duplexButton.disabled = documents.size === 0 || printing || Boolean(pendingPrint);
  const saveButton = document.querySelector('#save-as');
  saveButton.disabled = documents.size === 0 || printing || saving || Boolean(pendingPrint);
  saveButton.textContent = saving ? '正在生成…' : '另存为';
  const orderedDocs = [...documents.values()];
  for (const [index, doc] of orderedDocs.entries()) {
    const card = document.createElement('article'); card.className = 'file';
    const icon = document.createElement('div'); icon.className = 'icon'; icon.textContent = 'PDF';
    const meta = document.createElement('div'); meta.className = 'meta';
    const name = document.createElement('div'); name.className = 'name'; name.textContent = doc.name;
    const sub = document.createElement('div'); sub.className = 'sub'; sub.textContent = `${doc.pages} 页${doc.pages % 2 ? ' · 将补充空白页' : ''}`;
    meta.append(name, sub);
    const view = document.createElement('button'); view.className = 'remove'; view.title = '预览'; view.textContent = '预览'; view.onclick = () => showPreview(doc);
    const up = document.createElement('button'); up.className = 'order-button'; up.type = 'button'; up.textContent = '↑'; up.title = '上移'; up.setAttribute('aria-label', `上移 ${doc.name}`); up.disabled = index === 0; up.onclick = () => moveDocument(doc.path, -1);
    const down = document.createElement('button'); down.className = 'order-button'; down.type = 'button'; down.textContent = '↓'; down.title = '下移'; down.setAttribute('aria-label', `下移 ${doc.name}`); down.disabled = index === orderedDocs.length - 1; down.onclick = () => moveDocument(doc.path, 1);
    const remove = document.createElement('button'); remove.className = 'remove'; remove.title = '移除'; remove.textContent = '×'; remove.onclick = () => { documents.delete(doc.path); draw(); };
    card.append(icon, meta, view, up, down, remove); list.append(card);
  }
}
function moveDocument(path, offset) {
  const entries = [...documents.entries()];
  const from = entries.findIndex(([key]) => key === path);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= entries.length) return;
  [entries[from], entries[to]] = [entries[to], entries[from]];
  documents.clear();
  for (const [key, doc] of entries) documents.set(key, doc);
  draw();
}
function showPreview(doc) {
  document.querySelector('#preview-title').textContent = doc.name;
  document.querySelector('#preview-count').textContent = `${doc.pages} 页`;
  preview.querySelector('iframe').src = doc.url;
  preview.showModal();
}
async function addFiles() {
  const paths = await window.pdfApp.choose();
  const newPaths = paths.filter(p => !documents.has(p));
  if (!newPaths.length) return;
  try {
    const results = await window.pdfApp.inspect(newPaths);
    const skipped = [];
    for (const doc of results) {
      try { await loadPdfJs(doc); documents.set(doc.path, doc); }
      catch (e) {
        if (e?.name === 'PasswordException' || e?.code === pdfjsLib.PasswordResponses.NEED_PASSWORD || e?.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) skipped.push(doc.name);
        else throw e;
      }
    }
    draw();
    if (skipped.length) alert(`以下需要打开密码的 PDF 已跳过：\n${skipped.join('\n')}`);
  }
  catch (e) { alert(`无法读取 PDF：${e.message}`); }
}
async function printAll() {
  const paths = [...documents.keys()];
  if (!paths.length || printing || pendingPrint) return;
  const signature = JSON.stringify(paths);
  if (!batch || batch.signature !== signature) batch = { signature, next: 'even', file: null };
  printing = true; draw();
  try {
    if (!batch.file) batch.file = await prepareCombined(paths);
    const total = batch.file.printablePages;
    const parity = document.querySelector('#print-odd').checked ? 0 : 1;
    const pageIndices = [];
    for (let page = parity; page < total; page += 2) pageIndices.push(page);
    const subset = await window.pdfApp.createPrintSubset({ pdfPath: batch.file.path, pageIndices });
    const selectedParity = parity === 0 ? '奇数页' : '偶数页';
    pendingPrint = { path: subset.path, mode: 'manual' };
    document.querySelector('#print-review-title').textContent = `${selectedParity}打印预览`;
    document.querySelector('#print-review-count').textContent = `本轮共 ${pageIndices.length} 页`;
    printReview.querySelector('iframe').src = subset.url || `file://${subset.path}`;
    printReview.showModal();
  } catch (e) { alert(`无法打印合并文件：${e.message}`); }
  finally { printing = false; draw(); }
}
async function printDuplex() {
  const paths = [...documents.keys()];
  if (!paths.length || printing || pendingPrint) return;
  const signature = JSON.stringify(paths);
  if (!batch || batch.signature !== signature) batch = { signature, next: 'even', file: null };
  printing = true; draw();
  try {
    if (!batch.file) batch.file = await prepareCombined(paths);
    const pageIndices = Array.from({ length: batch.file.printablePages }, (_, index) => index);
    const subset = await window.pdfApp.createPrintSubset({ pdfPath: batch.file.path, pageIndices });
    pendingPrint = { path: subset.path, mode: 'duplex' };
    document.querySelector('#print-review-title').textContent = '自动双面打印预览';
    document.querySelector('#print-review-count').textContent = `完整文档，共 ${pageIndices.length} 页；将请求长边翻页双面打印`;
    printReview.querySelector('iframe').src = subset.url;
    printReview.showModal();
  } catch (e) { alert(`无法生成双面打印文件：${e.message}`); }
  finally { printing = false; draw(); }
}
async function saveCombinedAs() {
  const paths = [...documents.keys()];
  if (!paths.length || saving || printing || pendingPrint) return;
  const signature = JSON.stringify(paths);
  if (!batch || batch.signature !== signature) batch = { signature, next: 'even', file: null };
  saving = true; draw();
  try {
    if (!batch.file) batch.file = await prepareCombined(paths);
    const result = await window.pdfApp.saveBatchAs(batch.file.path);
    if (!result.canceled) alert(`已保存完整 PDF：\n${result.filePath}`);
  } catch (e) { alert(`另存 PDF 失败：${e.message}`); }
  finally { saving = false; draw(); }
}
async function confirmPrint() {
  if (!pendingPrint || printing) return;
  printing = true; draw();
  try {
    const mode = pendingPrint.mode;
    const result = await window.pdfApp.print({ pdfPath: pendingPrint.path, ...(mode === 'duplex' ? { duplexMode: 'longEdge' } : {}) });
    if (result.success) printReview.close();
    else if (result.reason) alert(`打印未完成：${result.reason}`);
  } catch (e) { alert(`无法打开系统打印窗口：${e.message}`); }
  finally { printing = false; draw(); }
}
document.querySelector('#add').onclick = addFiles;
document.querySelector('#close-preview').onclick = () => preview.close();
document.querySelector('#preview-all').onclick = async () => {
  const paths = [...documents.keys()];
  if (!paths.length) return;
  const button = document.querySelector('#preview-all'); button.disabled = true; button.textContent = '正在生成预览…';
  try {
    const merged = await prepareCombined(paths);
    document.querySelector('#preview-title').textContent = '合并预览（按列表顺序）';
    document.querySelector('#preview-count').textContent = `${merged.printablePages} 页，含自动补充空白页`;
    preview.querySelector('iframe').src = merged.url;
    preview.showModal();
  } catch (e) { alert(`无法生成合并预览：${e.message}`); }
  finally { button.disabled = false; button.textContent = '预览'; }
};
document.querySelector('#print-all').onclick = printAll;
document.querySelector('#print-odd').onchange = draw;
document.querySelector('#print-duplex').onclick = printDuplex;
document.querySelector('#save-as').onclick = saveCombinedAs;
document.querySelector('#cancel-print').onclick = () => printReview.close();
document.querySelector('#confirm-print').onclick = confirmPrint;
printReview.addEventListener('close', () => { printReview.querySelector('iframe').src = 'about:blank'; pendingPrint = null; draw(); });
preview.addEventListener('close', () => { preview.querySelector('iframe').src = 'about:blank'; });
draw();
