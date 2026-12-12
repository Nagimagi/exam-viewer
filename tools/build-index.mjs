#!/usr/bin/env node
/** Rebuild data/index.json from data/exams/*.json. */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMS_DIR = path.join(ROOT, 'data', 'exams');
const INDEX_FILE = path.join(ROOT, 'data', 'index.json');

export async function buildIndex({ silent = false } = {}) {
  let files = [];
  try {
    files = (await readdir(EXAMS_DIR)).filter((f) => f.endsWith('.json') && !f.startsWith('.'));
  } catch {
    files = [];
  }

  const exams = [];
  for (const file of files) {
    try {
      const raw = JSON.parse(await readFile(path.join(EXAMS_DIR, file), 'utf8'));
      const questions = Array.isArray(raw.questions) ? raw.questions : [];
      exams.push({
        id: raw.id || file.replace(/\.json$/, ''),
        file: `exams/${file}`,
        code: raw.code || '',
        provider: raw.provider || '',
        title: raw.title || '',
        questionCount: questions.length,
        caseStudyCount: Array.isArray(raw.caseStudies) ? raw.caseStudies.length : 0,
        scrapedAt: raw.scrapedAt || '',
      });
    } catch (err) {
      console.warn(`  ! skipping ${file}: ${err.message}`);
    }
  }

  exams.sort((a, b) => String(b.scrapedAt).localeCompare(String(a.scrapedAt)) || a.id.localeCompare(b.id));
  const index = { schemaVersion: 1, updatedAt: new Date().toISOString(), exams };
  await writeFile(INDEX_FILE, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  if (!silent) {
    console.log(`data/index.json: ${exams.length} exam(s)`);
    for (const e of exams) console.log(`  ${e.id} — ${e.questionCount} questions`);
  }
  return index;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildIndex().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
