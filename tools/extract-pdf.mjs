#!/usr/bin/env node
/** Dump the PDF text (debug helper for tools/import-pdf.mjs). */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { extractPdfText } from './lib/pdftext.mjs';

const [file, out, from, to] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node tools/extract-pdf.mjs <file.pdf> [out.txt] [fromPage] [toPage]');
  process.exit(1);
}

const { totalPages, text } = await extractPdfText(file, {
  from: Number(from) || 1,
  to: Number(to) || 0,
  onProgress: (p, total) => console.log(`  ...${p}/${total}`),
});
console.log(`pages: ${totalPages}`);
if (out) {
  await writeFile(path.resolve(out), text, 'utf8');
  console.log(`wrote ${out} (${text.length} chars)`);
} else {
  console.log(text.slice(0, 4000));
}
