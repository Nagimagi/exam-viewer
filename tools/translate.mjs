#!/usr/bin/env node
/**
 * Fill the `zh` side of every bilingual block in an exam JSON.
 *
 *   node tools/translate.mjs data/exams/ai-103.json
 *   node tools/translate.mjs data/exams/ai-103.json --engine openai --model gpt-4o-mini
 *   node tools/translate.mjs data/exams/ai-103.json --force --limit 20
 *
 * Engines
 *   google     translate.googleapis.com (no key, may be unreachable in some networks)
 *   openai     any OpenAI-compatible /chat/completions endpoint
 *              OPENAI_API_KEY, OPENAI_BASE_URL (default https://api.openai.com/v1),
 *              TRANSLATE_MODEL (default gpt-4o-mini)
 *   mymemory   api.mymemory.translated.net free tier (500 byte requests, daily quota);
 *              re-run the next day to continue, finished chunks are cached
 *
 * Results are cached in tools/.cache/translations.json, so re-runs only pay for
 * the blocks that changed.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_FILE = path.join(ROOT, 'tools', '.cache', 'translations.json');

/* ------------------------------------------------------------- html only */

export function splitHtml(html) {
  return String(html ?? '').split(/(<[^>]+>)/).filter((s) => s !== '');
}

function isTag(token) {
  return token.startsWith('<') && token.endsWith('>');
}

/**
 * Translate only the text runs of an HTML fragment, leaving tags untouched.
 * `translateBatch` receives every non-empty text run and returns the same
 * number of translated strings.
 */
export async function translateHtmlWith(html, translateBatch) {
  const tokens = splitHtml(html);
  const indexes = [];
  const texts = [];
  tokens.forEach((token, i) => {
    if (isTag(token) || !token.trim()) return;
    indexes.push(i);
    texts.push(token);
  });
  if (!indexes.length) return html;

  const out = await translateBatch(texts);
  if (!Array.isArray(out) || out.length !== texts.length) {
    throw new Error(`translator returned ${Array.isArray(out) ? out.length : 'no'} result(s) for ${texts.length} segment(s)`);
  }
  indexes.forEach((tokenIndex, j) => { tokens[tokenIndex] = out[j]; });
  return tokens.join('');
}

/* --------------------------------------------------------------- chunking */

const MYMEMORY_LIMIT = 480;

/**
 * Split text into pieces of at most `size` characters without breaking words,
 * preferring sentence boundaries. Used by the MyMemory engine, whose endpoint
 * rejects queries longer than 500 characters.
 */
export function chunkText(text, size = MYMEMORY_LIMIT) {
  const chunks = [];
  let current = '';
  const flush = () => { if (current.trim()) chunks.push(current); current = ''; };
  const addWords = (sentence) => {
    for (const word of sentence.split(/\s+/)) {
      if (!current) { current = word; continue; }
      if (current.length + 1 + word.length <= size) { current += ` ${word}`; continue; }
      flush();
      current = word;
    }
  };
  for (const sentence of String(text).split(/(?<=[.!?])\s+/)) {
    if (!sentence.trim()) continue;
    if (sentence.length > size) { flush(); addWords(sentence); continue; }
    if (current.length + 1 + sentence.length <= size) { current = current ? `${current} ${sentence}` : sentence; continue; }
    flush();
    current = sentence;
  }
  flush();
  return chunks;
}

/* ------------------------------------------------------------------- cli */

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

function usage() {
  console.log(`Usage: node tools/translate.mjs <data/exams/*.json> [options]

  --engine <google|openai|mymemory|none>   default: openai when OPENAI_API_KEY is set, else google
  --model <name>                  OpenAI-compatible model (env TRANSLATE_MODEL)
  --base-url <url>                OpenAI-compatible base URL (env OPENAI_BASE_URL)
  --api-key <key>                 API key (env OPENAI_API_KEY)
  --target <lang>                 Target language (default zh-CN)
  --fields <list>                 Which blocks to fill: stem,choices,answer,explanation,caseStudies
                                  (default all; e.g. --fields stem,choices to skip long explanations)
  --budget <chars>                Stop after translating this many source characters
  --force                         Re-translate blocks that already have zh
  --limit <n>                     Stop after n questions
  --dry-run                       Only report missing translations
`);
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const file = args._[0];
  if (!file || args.help) { usage(); process.exit(file ? 0 : 1); }

  const apiKey = args['api-key'] || process.env.OPENAI_API_KEY || '';
  const baseUrl = (args['base-url'] || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = args.model || process.env.TRANSLATE_MODEL || 'gpt-4o-mini';
  const target = args.target || 'zh-CN';
  const engine = args.engine || (apiKey ? 'openai' : 'google');
  const force = Boolean(args.force);
  const limit = Number(args.limit) || Infinity;
  const dryRun = Boolean(args['dry-run']);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  class StopTranslation extends Error {}

  let cache = {};
  try {
    cache = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
  } catch { cache = {}; }

  const cacheKey = (text) => createHash('sha1').update(`${engine}|${target}|${text}`).digest('hex');
  const stats = { blocks: 0, translated: 0, cached: 0, failed: 0, chars: 0 };
  const budget = Number(args.budget) || 0;
  const fields = String(args.fields || 'caseStudies,stem,choices,answer,explanation')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const want = (name) => fields.includes(name);
  let stopReason = '';

  async function googleTranslate(text) {
    const q = encodeURIComponent(text);
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=${encodeURIComponent(target)}&dt=t&q=${q}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`google HTTP ${res.status}`);
    const data = await res.json();
    return (data?.[0] || []).map((part) => part?.[0] || '').join('');
  }

  async function openaiTranslate(texts) {
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set');
    const system = [
      'You translate Microsoft certification exam questions from English to Simplified Chinese.',
      'Rules:',
      '- Translate faithfully and completely; never shorten, summarize or add explanations.',
      '- Keep product names, Azure service names, API names, code, answer letters and option labels in English (e.g. Microsoft Foundry, Microsoft Entra ID, Agent1, Project1, SC_Agent1_Dev).',
      '- The input may contain HTML tags such as <br>, <p>, <img src="...">. Keep every tag exactly as-is and only translate the text between tags.',
      '- Keep line breaks and list numbering.',
      `- Return a JSON array of strings with exactly ${texts.length} items and nothing else.`,
    ].join('\n');

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(texts) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`openai HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content || '';
    const match = content.match(/\[[\s\S]*\]/);
    if (!match) throw new Error('model did not return a JSON array');
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed) || parsed.length !== texts.length) {
      throw new Error(`expected ${texts.length} translations, got ${Array.isArray(parsed) ? parsed.length : 'none'}`);
    }
    return parsed.map((v) => String(v ?? ''));
  }

  async function translateSegment(text) {
    const key = cacheKey(text);
    if (cache[key]) { stats.cached += 1; return cache[key]; }

    const translate = engine === 'mymemory' ? mymemoryTranslate : googleTranslate;
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const out = await translate(text);
        if (!out || !out.trim()) throw new Error('empty translation');
        cache[key] = out;
        stats.translated += 1;
        await sleep(engine === 'mymemory' ? 1200 : 120);
        return out;
      } catch (err) {
        if (err instanceof StopTranslation) throw err;
        lastError = err;
        if (attempt === 3) break;
        await sleep(attempt * 1500);
      }
    }
    throw lastError;
  }

  /* ---------------------------------------------------------- mymemory */

  const decodeEntities = (value) => String(value)
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

  async function mymemoryChunk(chunk) {
    if (budget && stats.chars + chunk.length > budget) {
      throw new StopTranslation(`character budget of ${budget} reached`);
    }
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(chunk)}&langpair=${encodeURIComponent(`en|${target}`)}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
    if (res.status === 429) throw new StopTranslation('daily quota reached (HTTP 429)');
    if (!res.ok) throw new Error(`mymemory HTTP ${res.status}`);
    const data = await res.json();
    const detail = String(data?.responseDetails || '');
    const translated = decodeEntities(data?.responseData?.translatedText || '');
    if (/MYMEMORY WARNING|QUOTA/i.test(translated) || /MYMEMORY WARNING|QUOTA/i.test(detail)) {
      throw new StopTranslation('daily quota reached (MyMemory free limit)');
    }
    if (data?.quotaFinished) throw new StopTranslation('daily quota reached (quotaFinished)');
    if (data?.responseStatus !== 200) throw new Error(`mymemory ${data?.responseStatus}: ${detail.slice(0, 120)}`);
    if (!translated.trim()) throw new Error('empty translation');
    stats.chars += chunk.length;
    return translated;
  }

  /** Translate line by line so headings and paragraph breaks survive. */
  async function mymemoryTranslate(text) {
    const lines = String(text).split('\n');
    const out = [];
    for (const line of lines) {
      if (!/[A-Za-z]/.test(line)) { out.push(line); continue; }
      const pieces = [];
      for (const chunk of chunkText(line)) pieces.push(await mymemoryChunk(chunk));
      out.push(pieces.join(' '));
    }
    return out.join('\n');
  }

  async function translateHtml(html) {
    if (engine !== 'openai') {
      return translateHtmlWith(html, async (texts) => {
        const out = [];
        for (const t of texts) out.push(await translateSegment(t));
        return out;
      });
    }
    return translateHtmlWith(html, async (texts) => {
      const result = new Array(texts.length);
      const pending = [];
      for (let i = 0; i < texts.length; i += 1) {
        const cached = cache[cacheKey(texts[i])];
        if (cached) { stats.cached += 1; result[i] = cached; } else { pending.push(i); }
      }
      if (pending.length) {
        const batch = pending.map((i) => texts[i]);
        let out;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          try { out = await openaiTranslate(batch); break; } catch (err) {
            if (attempt === 3) throw err;
            await sleep(attempt * 2000);
          }
        }
        pending.forEach((segIndex, j) => {
          cache[cacheKey(texts[segIndex])] = out[j];
          result[segIndex] = out[j];
          stats.translated += 1;
        });
      }
      return result;
    });
  }

  const blockOf = (value) => {
    if (value == null) return { en: '', zh: '' };
    if (typeof value === 'string') return { en: value, zh: '' };
    return { en: value.en || '', zh: value.zh || '' };
  };

  async function ensureBlock(block, label) {
    if (!block || typeof block !== 'object') return;
    if (!block.en || !String(block.en).trim()) return;
    if (block.zh && !force) return;
    if (!dryRun && engine !== 'none' && stopReason) return;
    stats.blocks += 1;
    if (dryRun || engine === 'none') return;
    try {
      block.zh = await translateHtml(String(block.en));
    } catch (err) {
      if (err instanceof StopTranslation) {
        stopReason = err.message;
        console.warn(`  ! stopping: ${err.message}`);
        return;
      }
      stats.failed += 1;
      console.warn(`  ! ${label}: ${err.message}`);
    }
  }

  console.log(`Engine: ${engine}${engine === 'openai' ? ` (${model} @ ${baseUrl})` : ''} · target ${target}`);
  if (engine === 'openai' && !apiKey) {
    console.error('OPENAI_API_KEY is missing.');
    process.exit(1);
  }

  if (!['google', 'openai', 'mymemory', 'none'].includes(engine)) {
    console.error(`Unknown engine "${engine}". Use google, openai, mymemory or none.`);
    process.exit(1);
  }

  if (!dryRun && engine === 'mymemory') {
    console.log('MyMemory: 480 characters per request, daily quota is shared per IP.');
  }

  if (!dryRun && engine === 'google') {
    try {
      await googleTranslate('hello');
      console.log('Google Translate reachable.');
    } catch (err) {
      console.error(`\nGoogle Translate is unreachable from this machine (${err.message}).`);
      console.error('Point the tool at an OpenAI-compatible endpoint instead, for example:');
      console.error('  $env:OPENAI_API_KEY="sk-..."');
      console.error('  $env:OPENAI_BASE_URL="https://api.deepseek.com/v1"   # or https://api.openai.com/v1, http://localhost:11434/v1');
      console.error('  node tools/translate.mjs data/exams/ai-103.json --engine openai --model deepseek-chat');
      process.exit(2);
    }
  }

  const examPath = path.resolve(file);
  const exam = JSON.parse(await readFile(examPath, 'utf8'));

  exam.title = blockOf(exam.title);
  exam.description = blockOf(exam.description);
  for (const cs of exam.caseStudies || []) {
    cs.title = blockOf(cs.title);
    cs.body = blockOf(cs.body);
  }
  for (const q of exam.questions || []) {
    q.stem = blockOf(q.stem);
    q.explanation = blockOf(q.explanation);
    for (const c of q.choices || []) c.text = blockOf(c.text);
    q.answer = q.answer || {};
    q.answer.text = blockOf(q.answer.text);
  }

  if (!dryRun && engine !== 'none') {
    await ensureBlock(exam.title, 'title');
    await ensureBlock(exam.description, 'description');
  }

  const saveCache = async () => {
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify(cache, null, 0), 'utf8');
  };

  for (const cs of exam.caseStudies || []) {
    if (want('caseStudies')) {
      await ensureBlock(cs.title, `${cs.id} title`);
      await ensureBlock(cs.body, `${cs.id} body`);
    }
    if (!dryRun && engine !== 'none') {
      await saveCache();
      await writeFile(examPath, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
    }
  }

  let processed = 0;
  for (const q of exam.questions || []) {
    if (processed >= limit) break;
    processed += 1;
    const before = stats.translated;
    if (want('stem')) await ensureBlock(q.stem, `q${q.number} stem`);
    if (want('choices')) for (const c of q.choices || []) await ensureBlock(c.text, `q${q.number} choice ${c.key}`);
    if (want('answer')) await ensureBlock(q.answer?.text, `q${q.number} answer`);
    if (want('explanation')) await ensureBlock(q.explanation, `q${q.number} explanation`);
    if (stats.translated > before) console.log(`  q${q.number}: translated`);
    if (processed % 10 === 0) {
      await saveCache();
      if (!dryRun && engine !== 'none') {
        await writeFile(examPath, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
      }
    }
  }

  if (!dryRun && engine !== 'none') {
    await writeFile(examPath, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
  }
  await saveCache();

  const remaining = (exam.questions || []).reduce((acc, q) => {
    const missing = (q.stem?.zh ? 0 : 1)
      + (q.choices || []).filter((c) => c.text?.en && !c.text?.zh).length;
    return acc + missing;
  }, 0);

  console.log('');
  console.log(`Blocks: ${stats.blocks} · translated: ${stats.translated} · cache hits: ${stats.cached} · failed: ${stats.failed}`);
  if (engine === 'mymemory') console.log(`Source characters sent this run: ${stats.chars}`);
  console.log(`Questions without zh: ${remaining}`);
  if (stopReason) {
    console.log(`Stopped early: ${stopReason}`);
    console.log('Finished chunks are cached, so running the same command again resumes where this run ended.');
  }
  if (dryRun) console.log('Dry run: nothing written.');
  if (stats.failed && !stats.translated) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
