/**
 * Extract figures from the PDF and attach them to the right question.
 *
 * The dump prints an answer-area image after "Hot Area:" / "Select and Place:"
 * and occasionally screenshots inside the stem. Images are placed in reading
 * order, so each image belongs to the closest anchor above it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const MIN_WIDTH = 60;
const MIN_HEIGHT = 24;

/* ------------------------------------------------------------------- png */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export function encodePng(width, height, kind, data) {
  const channels = kind === 3 ? 4 : kind === 2 ? 3 : 1;
  const rowLength = width * channels;
  const raw = Buffer.alloc((rowLength + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowLength + 1);
    raw[rowStart] = 0;
    Buffer.from(data.buffer, data.byteOffset + y * rowLength, rowLength).copy(raw, rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : channels === 3 ? 2 : 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------------------------------------------------------- extract */

function imageFromOp(page, args) {
  const objId = typeof args[0] === 'string' ? args[0] : null;
  if (!objId) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => finish(null), 2500);
    function finish(value) { if (done) return; done = true; clearTimeout(timer); resolve(value); }
    const stores = [page.objs, page.commonObjs].filter(Boolean);
    for (const store of stores) {
      try {
        const value = store.get(objId);
        if (value) { finish(value); return; }
      } catch { /* not loaded yet */ }
    }
    for (const store of stores) {
      try { store.get(objId, finish); } catch { /* ignore */ }
    }
  });
}

function pageLines(content) {
  const lines = new Map();
  for (const item of content.items) {
    if (!item.str) continue;
    const y = Math.round(item.transform[5]);
    if (!lines.has(y)) lines.set(y, []);
    lines.get(y).push({ x: item.transform[4], str: item.str });
  }
  return [...lines.entries()]
    .map(([y, items]) => ({ y, text: items.sort((a, b) => a.x - b.x).map((i) => i.str).join('').trim() }))
    .sort((a, b) => b.y - a.y);
}

/** Walk the operator list and capture image draws plus the current transform. */
export async function extractFigures(pdfPath) {
  const { readFile } = await import('node:fs/promises');
  const data = new Uint8Array(await readFile(pdfPath));
  const doc = await getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;

  const figures = [];
  const anchors = [];
  const seenFigures = new Set();

  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const lines = pageLines(content);
    let currentQuestion = null;

    for (const line of lines) {
      const qm = /^QUESTION\b/.exec(line.text);
      if (qm) {
        currentQuestion = `p${p}y${line.y}`;
        anchors.push({ page: p, y: line.y, kind: 'question', key: currentQuestion, text: line.text });
        continue;
      }
      if (/^(Hot Area:|Select and Place:)/.test(line.text)) {
        anchors.push({ page: p, y: line.y, kind: 'answer', key: currentQuestion, text: line.text });
      }
    }

    const ops = await page.getOperatorList();
    const state = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const stack = [];
    for (let i = 0; i < ops.fnArray.length; i += 1) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i];
      if (fn === OPS.save) stack.push({ ...state });
      else if (fn === OPS.restore) Object.assign(state, stack.pop() || { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      else if (fn === OPS.transform) {
        const [a, b, c, d, e, f] = args;
        const next = {
          a: state.a * a + state.c * b,
          b: state.b * a + state.d * b,
          c: state.a * c + state.c * d,
          d: state.b * c + state.d * d,
          e: state.a * e + state.c * f + state.e,
          f: state.b * e + state.d * f + state.f,
        };
        Object.assign(state, next);
      } else if (fn === OPS.paintImageXObject) {
        const seenKey = `${p}:${args[0]}`;
        if (seenFigures.has(seenKey)) continue;
        const width = Math.abs(state.a) * (args[1] || 0) || args[1];
        const height = Math.abs(state.d) * (args[2] || 0) || args[2];
        const img = await imageFromOp(page, args);
        if (!img || img.width < MIN_WIDTH || img.height < MIN_HEIGHT) continue;
        seenFigures.add(seenKey);
        figures.push({
          page: p,
          x: state.e,
          y: state.f,
          width: img.width,
          height: img.height,
          kind: img.kind,
          data: img.data,
          objId: args[0],
          printedWidth: width,
          printedHeight: height,
        });
      }
    }
  }

  return { figures, anchors };
}

/** Assign each figure to the question whose anchor is directly above it. */
export function attachFigures(figures, anchors) {
  const sorted = anchors.slice().sort((a, b) => (a.page - b.page) || (b.y - a.y));
  const byKey = new Map();
  for (const fig of figures) {
    let anchor = null;
    for (const a of sorted) {
      if (a.page < fig.page || (a.page === fig.page && a.y > fig.y)) anchor = a;
      else if (a.page > fig.page || (a.page === fig.page && a.y <= fig.y)) break;
    }
    if (!anchor) continue;
    const key = anchor.kind === 'answer' ? anchor.key : anchor.key;
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, { stem: [], answer: [] });
    byKey.get(key)[anchor.kind === 'answer' ? 'answer' : 'stem'].push(fig);
  }
  return byKey;
}

export async function saveFigures(byKey, outDir, urlPrefix) {
  await mkdir(outDir, { recursive: true });
  const result = new Map();
  let n = 0;
  for (const [key, groups] of byKey) {
    const entry = { stem: [], answer: [] };
    for (const kind of ['stem', 'answer']) {
      for (const fig of groups[kind]) {
        n += 1;
        const name = `fig-${String(n).padStart(3, '0')}.png`;
        await writeFile(path.join(outDir, name), encodePng(fig.width, fig.height, fig.kind, fig.data));
        entry[kind].push({ src: `${urlPrefix}/${name}`, width: fig.width, height: fig.height });
      }
    }
    result.set(key, entry);
  }
  return result;
}
