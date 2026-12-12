#!/usr/bin/env node
/**
 * Import the Chinese reference bank published at exam.cybervoidstar.com
 * (the site the project was modelled after) into schema v1.
 *
 *   node tools/import-mirror.mjs
 *   node tools/import-mirror.mjs --file %TEMP%\questions.json --out data/exams/ai-103-zh-reference.json
 *
 * The mirror has 161 questions with answers and Chinese stems, but **no
 * case-study body** and no English stems. It is meant as an offline study
 * fallback, not as a replacement for the full ExamTopics import.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SOURCE = 'http://exam.cybervoidstar.com/data/questions.json';

const args = parseArgs(process.argv.slice(2));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) { out._.push(token); continue; }
    const [key, inline] = token.slice(2).split('=');
    if (inline != null) { out[key] = inline; continue; }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i += 1; } else { out[key] = true; }
  }
  return out;
}

const block = (en, zh) => ({ en: en || '', zh: zh || '' });

function mapSingleOrMultiple(q) {
  const choices = (q.options || []).map((o, i) => ({
    key: String(o.key || String.fromCharCode(65 + i)).toUpperCase().slice(0, 2),
    text: block(o.textEn, o.text),
  }));
  const letters = (q.answer || [])
    .map((a) => String(a).toUpperCase().trim())
    .filter((a) => choices.some((c) => c.key === a));
  return {
    type: q.type === 'multiple' || letters.length > 1 ? 'multiple' : 'single',
    multi: letters.length > 1,
    choices,
    answer: { letters, text: block('', '') },
  };
}

function answerLines(q) {
  const lines = [];
  if (q.type === 'select') {
    for (const f of q.fields || []) lines.push(`${f.label || f.key}: ${f.answer}`);
  } else if (q.type === 'judge') {
    for (const s of q.statements || []) lines.push(`${s.text}  →  ${s.answer}`);
  } else if (q.type === 'drag') {
    for (const t of q.targets || []) lines.push(`${t.label || t.key} = ${t.answer}`);
  }
  const text = lines.length ? lines.join('\n') : (q.answerText || '');
  return block('', text);
}

function mapQuestion(q, index) {
  const base = {
    id: `m${q.id}`,
    number: Number(q.id) || index + 1,
    topic: String(q.module || ''),
    stem: block('', q.stem),
    votes: [],
    discussions: 0,
  };
  if (q.type === 'single' || q.type === 'multiple') {
    return { ...base, ...mapSingleOrMultiple(q) };
  }
  return { ...base, type: 'hotspot', multi: false, choices: [], answer: { letters: [], text: answerLines(q) } };
}

async function loadSource() {
  if (args.file) return JSON.parse(await readFile(path.resolve(args.file), 'utf8'));
  const url = args.url || DEFAULT_SOURCE;
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

async function main() {
  const data = await loadSource();
  const bank = (data.banks || [])[0];
  if (!bank || !Array.isArray(bank.questions)) throw new Error('Unexpected mirror payload: no banks[0].questions');

  const exam = {
    schemaVersion: 1,
    id: args.id || 'ai-103-zh-reference',
    code: 'AI-103',
    provider: 'Microsoft',
    title: block('AI-103 Chinese reference set', 'AI-103 中文参考题库'),
    description: block(
      `${bank.questions.length} questions with answers, imported from ${bank.source || 'exam.cybervoidstar.com'}. Case-study bodies are not included in that source; use the ExamTopics import for those.`,
      `${bank.questions.length} 道题（含答案），来源：${bank.source || 'exam.cybervoidstar.com'}。该来源不含案例研究正文；需要案例研究请使用 ExamTopics 导入。`,
    ),
    sourceUrl: 'http://exam.cybervoidstar.com/',
    scrapedAt: new Date().toISOString(),
    generator: 'tools/import-mirror.mjs',
    caseStudies: [],
    questions: bank.questions.map(mapQuestion),
  };

  const out = path.resolve(ROOT, args.out || path.join('data', 'exams', `${exam.id}.json`));
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');

  const counts = exam.questions.reduce((acc, q) => { acc[q.type] = (acc[q.type] || 0) + 1; return acc; }, {});
  console.log(`Wrote ${path.relative(ROOT, out)} — ${exam.questions.length} questions (${JSON.stringify(counts)})`);
  console.log('Next: node tools/build-index.mjs');
}

main().catch((err) => {
  console.error(`Import failed: ${err.message}`);
  process.exitCode = 1;
});
