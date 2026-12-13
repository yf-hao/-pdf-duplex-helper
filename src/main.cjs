const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { PDFDocument, degrees } = require('pdf-lib');

function createWindow() {
  const win = new BrowserWindow({ width: 1120, height: 800, minWidth: 820, minHeight: 620, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false } });
  win.loadFile(path.join(__dirname, 'index.html'));
}
app.whenReady().then(() => { createWindow(); app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); }); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
ipcMain.handle('choose-pdfs', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF 文件', extensions: ['pdf'] }] });
  return result.canceled ? [] : result.filePaths;
});
ipcMain.handle('inspect-pdfs', async (_, paths) => Promise.all(paths.map(async (filePath) => {
  return { path: filePath, name: path.basename(filePath), url: pathToFileURL(filePath).href };
})));
ipcMain.handle('read-pdf', async (_, filePath) => new Uint8Array(await fs.readFile(filePath)));
ipcMain.handle('prepare-batch', async (_, documents) => {
  const merged = await PDFDocument.create();
  const a4 = { width: 595.28, height: 841.89 };
  for (const document of documents) {
    for (const jpegDataUrl of document.pages) {
      const jpegBytes = Buffer.from(jpegDataUrl.split(',')[1], 'base64');
      const embedded = await merged.embedJpg(jpegBytes);
      const page = merged.addPage([a4.width, a4.height]);
      const rotateToPortrait = embedded.width > embedded.height;
      const fitWidth = rotateToPortrait ? embedded.height : embedded.width;
      const fitHeight = rotateToPortrait ? embedded.width : embedded.height;
      const scale = Math.min(a4.width / fitWidth, a4.height / fitHeight);
      const width = embedded.width * scale;
      const height = embedded.height * scale;
      if (rotateToPortrait) {
        page.drawImage(embedded, { x: (a4.width + height) / 2, y: (a4.height - width) / 2, width, height, rotate: degrees(90) });
      } else {
        page.drawImage(embedded, { x: (a4.width - width) / 2, y: (a4.height - height) / 2, width, height });
      }
    }
    if (document.pages.length % 2) merged.addPage([a4.width, a4.height]);
  }
  const pageCount = merged.getPageCount();
  const outputPath = path.join(app.getPath('temp'), `autoprint-batch-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`);
  await fs.writeFile(outputPath, await merged.save());
  return { path: outputPath, pages: pageCount, printablePages: merged.getPageCount(), url: pathToFileURL(outputPath).href };
});
ipcMain.handle('create-print-subset', async (_, { pdfPath, pageIndices }) => {
  const source = await PDFDocument.load(await fs.readFile(pdfPath));
  const subset = await PDFDocument.create();
  const pages = await subset.copyPages(source, pageIndices);
  for (const page of pages) subset.addPage(page);
  const outputPath = path.join(app.getPath('temp'), `autoprint-pages-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`);
  await fs.writeFile(outputPath, await subset.save());
  return { path: outputPath, pages: pages.length, url: pathToFileURL(outputPath).href };
});
ipcMain.handle('save-batch-as', async (_, sourcePath) => {
  const result = await dialog.showSaveDialog({
    title: '另存合并后的 PDF',
    defaultPath: path.join(app.getPath('documents'), '合并打印文件.pdf'),
    filters: [{ name: 'PDF 文件', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await fs.copyFile(sourcePath, result.filePath);
  return { canceled: false, filePath: result.filePath };
});
ipcMain.handle('print-pdf', async (event, { pdfPath, pageRanges, duplexMode }) => {
  const printWin = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
  await printWin.loadURL(pathToFileURL(pdfPath).href);
  return new Promise((resolve) => printWin.webContents.print({ printBackground: true, pageSize: 'A4', landscape: false, ...(duplexMode ? { duplexMode } : {}), ...(pageRanges ? { pageRanges } : {}) }, (success, reason) => { printWin.close(); resolve({ success, reason }); }));
});
