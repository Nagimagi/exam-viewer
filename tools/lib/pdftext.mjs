import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** Extract text from every page, reconstructing lines from glyph positions. */
export async function extractPdfText(file, { from = 1, to = 0, onProgress } = {}) {
  const data = new Uint8Array(await readFile(file));
  const doc = await getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
  const total = doc.numPages;
  const last = to > 0 ? Math.min(to, total) : total;
  const chunks = [];

  for (let p = from; p <= last; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = new Map();
    for (const item of content.items) {
      if (!item.str) continue;
      const y = Math.round(item.transform[5]);
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push({ x: item.transform[4], str: item.str });
    }
    const ys = [...lines.keys()].sort((a, b) => b - a);
    const text = ys.map((y) => lines.get(y).sort((a, b) => a.x - b.x).map((i) => i.str).join('')).join('\n');
    chunks.push(`\n===== PAGE ${p} =====\n${text}`);
    if (onProgress && p % 20 === 0) onProgress(p, last);
  }

  return { totalPages: total, text: chunks.join('\n') };
}
