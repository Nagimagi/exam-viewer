#!/usr/bin/env node
/**
 * Import an ExamTopics question bank into data/exams/<id>.json.
 *
 *   node tools/scrape.mjs --exam microsoft/ai-103 --pages all
 *   node tools/scrape.mjs --exam microsoft/ai-103 --pages 1-3
 *   node tools/scrape.mjs --url https://www.examtopics.com/exams/microsoft/ai-103/view/ --pages 1
 *
 * Pages beyond the first require an ExamTopics account (the site now asks you
 * to log in). Export your browser cookies with the `--cookie` flag or the
 * EXAMTOPICS_COOKIE environment variable.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parsePage, attachCaseStudies } from './lib/examtopics.mjs';
import { textBlock } from './lib/html.mjs';
import { buildIndex } from './build-index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, 'tools', '.cache', 'pages');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const args = parseArgs(process.argv.slice(2));

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) { out._.push(token); continue; }
    const [rawKey, inline] = token.slice(2).split('=');
    const key = rawKey.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (inline != null) { out[key] = inline; continue; }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { out[key] = next; i += 1; } else { out[key] = true; }
  }
  return out;
}

function usage(code = 0) {
  console.log(`ExamTopics importer

Usage:
  node tools/scrape.mjs --exam microsoft/ai-103 [options]

Options:
  --exam <provider/slug>   Exam path on ExamTopics (e.g. microsoft/ai-103)
  --url <url>              Full URL of any /view/ page (alternative to --exam)
  --pages <all|1|1-5|1,3>  Pages to import (default: all)
  --out <file>             Output JSON (default: data/exams/<slug>.json)
  --cookie <string>        Cookie header value for authenticated pages
  --cookie-file <file>     File containing the cookie header
  --delay <ms>             Delay between requests (default 1500)
  --fresh                  Ignore cached HTML under tools/.cache/pages
  --dry-run                Parse but do not write files
  -h, --help               Show this help

Environment:
  EXAMTOPICS_COOKIE        Same as --cookie
`);
  process.exit(code);
}

if (args.help || args.h) usage(0);
if (!args.exam && !args.url) usage(1);

function resolveExamPath() {
  if (args.exam) {
    const parts = String(args.exam).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    if (parts.length < 2) throw new Error('--exam expects <provider>/<slug>, e.g. microsoft/ai-103');
    return { provider: parts[0], slug: parts[1] };
  }
  const url = new URL(args.url);
  const parts = url.pathname.split('/').filter(Boolean);
  const examsIndex = parts.indexOf('exams');
  if (examsIndex < 0 || parts.length < examsIndex + 3) throw new Error('Cannot derive exam path from URL');
  return { provider: parts[examsIndex + 1], slug: parts[examsIndex + 2] };
}

const examPath = resolveExamPath();
const examId = examPath.slug.toLowerCase();
const examCode = examId.toUpperCase();
const outFile = path.resolve(ROOT, args.out || path.join('data', 'exams', `${examId}.json`));

function pageUrl(page) {
  const base = `https://www.examtopics.com/exams/${examPath.provider}/${examPath.slug}/view/`;
  return page <= 1 ? base : `${base}${page}/`;
}

function parsePageSelection(value, totalPages) {
  if (!value || value === 'all') return Array.from({ length: Math.max(1, totalPages || 1) }, (_, i) => i + 1);
  const pages = new Set();
  for (const chunk of String(value).split(',')) {
    const range = chunk.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      for (let p = Number(range[1]); p <= Number(range[2]); p += 1) pages.add(p);
    } else if (/^\d+$/.test(chunk.trim())) {
      pages.add(Number(chunk.trim()));
    }
  }
  return [...pages].sort((a, b) => a - b);
}

async function resolveCookie() {
  if (args.cookie) return String(args.cookie);
  if (args.cookieFile) return (await readFile(path.resolve(args.cookieFile), 'utf8')).trim();
  return process.env.EXAMTOPICS_COOKIE || '';
}

const cookie = await resolveCookie();
const delayMs = Number(args.delay) || 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(page, attempt = 1) {
  const cacheFile = path.join(CACHE_DIR, `${examId}-${page}.html`);
  if (!args.fresh) {
    try {
      const cached = await readFile(cacheFile, 'utf8');
      if (cached.length > 2000) return { html: cached, fromCache: true };
    } catch { /* not cached */ }
  }

  const headers = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Cache-Control': 'no-cache',
  };
  if (cookie) headers.Cookie = cookie;

  try {
    const res = await fetch(pageUrl(page), { headers, signal: AbortSignal.timeout(45_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cacheFile, html, 'utf8');
    return { html, fromCache: false };
  } catch (err) {
    if (attempt >= 3) throw err;
    console.warn(`  page ${page}: ${err.message} — retry ${attempt}/2 in ${attempt * 2}s`);
    await sleep(attempt * 2000);
    return fetchPage(page, attempt + 1);
  }
}

async function main() {
  console.log(`Importing ${examPath.provider}/${examPath.slug}`);

  const first = await fetchPage(1);
  const firstParsed = parsePage(first.html);
  if (!firstParsed.questions.length) {
    if (firstParsed.meta.loginWall) {
      throw new Error('ExamTopics returned a login wall. Provide --cookie (or EXAMTOPICS_COOKIE) from a logged-in browser session.');
    }
    throw new Error('No questions parsed from page 1 — the markup may have changed.');
  }

  const totalPages = firstParsed.meta.totalPages || 1;
  const pages = parsePageSelection(args.pages || 'all', totalPages);
  console.log(`Site reports ${totalPages} page(s); importing ${pages.length} (${first.fromCache ? 'from cache' : 'fresh'})`);

  const rawQuestions = [];
  const warnings = [];
  let title = firstParsed.meta.title;
  let blocked = 0;

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    let parsed;
    if (page === 1) {
      parsed = firstParsed;
    } else {
      await sleep(delayMs + Math.floor(Math.random() * 400));
      const { html } = await fetchPage(page);
      parsed = parsePage(html);
    }
    if (!parsed.questions.length) {
      blocked += 1;
      warnings.push(`page ${page}: no questions (${parsed.meta.loginWall ? 'login required' : 'empty page'})`);
      continue;
    }
    rawQuestions.push(...parsed.questions);
    console.log(`  page ${page}: ${parsed.questions.length} questions (total ${rawQuestions.length})`);
  }

  const seen = new Set();
  const unique = rawQuestions.filter((q) => (seen.has(q.id) ? false : (seen.add(q.id), true)));
  unique.sort((a, b) => a.number - b.number);

  const { caseStudies, questions } = attachCaseStudies(unique);

  const exam = {
    schemaVersion: 1,
    id: examId,
    code: examCode,
    provider: examPath.provider.charAt(0).toUpperCase() + examPath.provider.slice(1),
    title: textBlock(title || `${examCode} question bank`),
    description: textBlock(firstParsed.meta.description || ''),
    sourceUrl: `https://www.examtopics.com/exams/${examPath.provider}/${examPath.slug}/`,
    scrapedAt: new Date().toISOString(),
    generator: 'tools/scrape.mjs',
    caseStudies,
    questions: questions.map((q) => ({
      id: q.id,
      number: q.number,
      topic: q.topic,
      type: q.type,
      multi: q.multi,
      caseStudyId: q.caseStudyId,
      stem: textBlock(q.stemHtml),
      choices: q.choices,
      answer: {
        letters: q.answer.letters,
        text: q.answer.text,
        images: q.answer.images,
      },
      votes: q.answer.votes,
      discussions: q.discussions,
    })),
  };

  console.log('');
  console.log(`Parsed ${questions.length} questions, ${caseStudies.length} case studies.`);
  if (!questions.length) {
    throw new Error('No questions were parsed — nothing written. Check the cookie/login state or the page markup.');
  }
  const withoutStem = questions.filter((q) => !q.stemHtml).length;
  if (withoutStem) warnings.push(`${withoutStem} question(s) have an empty stem`);

  if (blocked) {
    warnings.push(`${blocked} page(s) were blocked. ExamTopics requires a logged-in cookie for pages 2+.`);
  }
  for (const w of warnings) console.warn(`  ! ${w}`);

  if (args.dryRun) {
    console.log('Dry run: nothing written.');
    return;
  }

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, outFile)}`);

  const index = await buildIndex({ silent: true });
  console.log(`Updated data/index.json (${index.exams.length} exam(s))`);
  console.log('\nNext: node tools/translate.mjs ' + path.relative(ROOT, outFile));
}

main().catch((err) => {
  console.error(`\nImport failed: ${err.message}`);
  process.exitCode = 1;
});
