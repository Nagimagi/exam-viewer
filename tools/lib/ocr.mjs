import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SCRIPT = path.join(HERE, 'ocr.ps1');
const CACHE_DIR = path.join(ROOT, 'tools', '.cache', 'ocr');

const cachePath = (file, scale, language) => {
  const key = createHash('sha1').update(`${path.resolve(file)}|${scale}|${language}`).digest('hex');
  return path.join(CACHE_DIR, `${key}.json`);
};

/**
 * Run the Windows OCR engine over image files.
 *
 * Returns `{ [absolutePath]: [{ text, words: [{ text, x, y, w, h }] }] }`.
 * Results are cached per file so re-running an import is cheap.
 */
export async function ocrImages(files, { scale = 2, language = 'en-GB', cache = true } = {}) {
  const result = {};
  const pending = [];

  for (const file of files) {
    const absolute = path.resolve(file);
    if (cache) {
      try {
        result[absolute] = (JSON.parse(await readFile(cachePath(absolute, scale, language), 'utf8'))).lines;
        continue;
      } catch { /* not cached yet */ }
    }
    pending.push(absolute);
  }

  if (pending.length) {
    await mkdir(CACHE_DIR, { recursive: true });
    const inputJson = path.join(CACHE_DIR, `input-${process.pid}-${Date.now()}.json`);
    const outputJson = path.join(CACHE_DIR, `output-${process.pid}-${Date.now()}.json`);
    await writeFile(inputJson, JSON.stringify(pending), 'utf8');

    const run = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT,
        '-InputJson', inputJson, '-OutputJson', outputJson, '-Scale', String(scale), '-Language', language],
      { encoding: 'utf8' },
    );
    if (run.status !== 0) {
      throw new Error(`OCR failed: ${(run.stderr || run.stdout || '').trim().slice(0, 500)}`);
    }

    const parsed = JSON.parse(await readFile(outputJson, 'utf8'));
    for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
      const absolute = path.resolve(entry.path);
      result[absolute] = entry.lines;
      if (cache) await writeFile(cachePath(absolute, scale, language), JSON.stringify({ lines: entry.lines }), 'utf8');
    }

    await readFile(outputJson).catch(() => {});
  }

  return result;
}

export function lineBox(line) {
  const words = line.words || [];
  if (!words.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x0 = Math.min(...words.map((w) => w.x));
  const y0 = Math.min(...words.map((w) => w.y));
  const x1 = Math.max(...words.map((w) => w.x + w.w));
  const y1 = Math.max(...words.map((w) => w.y + w.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * OCR small crops at a high scale. Used to re-read a highlighted row the page
 * level pass missed (single characters such as "0" are often dropped).
 */
export async function ocrCrops(jobs, { language = 'en-GB' } = {}) {
  if (!jobs.length) return [];
  await mkdir(CACHE_DIR, { recursive: true });
  const inputJson = path.join(CACHE_DIR, `crop-in-${process.pid}-${Date.now()}.json`);
  const outputJson = path.join(CACHE_DIR, `crop-out-${process.pid}-${Date.now()}.json`);
  await writeFile(inputJson, JSON.stringify(jobs), 'utf8');

  const run = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'ocr-crop.ps1'),
      '-InputJson', inputJson, '-OutputJson', outputJson, '-Language', language],
    { encoding: 'utf8' },
  );
  if (run.status !== 0) throw new Error(`crop OCR failed: ${(run.stderr || run.stdout || '').trim().slice(0, 300)}`);

  const parsed = JSON.parse(await readFile(outputJson, 'utf8'));
  return (Array.isArray(parsed) ? parsed : [parsed]).map((entry) => String(entry.text || '').trim());
}
