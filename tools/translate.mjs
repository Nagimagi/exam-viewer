#!/usr/bin/env node
/**
 * Fill the `zh` side of every bilingual block in an exam JSON.
 *
 *   node tools/translate.mjs data/exams/ai-103.json
 *   node tools/translate.mjs data/exams/ai-103.json --engine openai --model gpt-4o-mini
 *   node tools/translate.mjs data/exams/ai-103.json --force --limit 20
 *
 * Engines
 *   google   translate.googleapis.com (no key, may be unreachable in some networks)
 *   openai   any OpenAI-compatible /chat/completions endpoint
 *            OPENAI_API_KEY, OPENAI_BASE_URL (default https://api.openai.com/v1),
 *            TRANSLATE_MODEL (default gpt-4o-mini)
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

  --engine <google|openai|none>   default: openai when OPENAI_API_KEY is set, else google
  --model <name>                  OpenAI-compatible model (env TRANSLATE_MODEL)
  --base-url <url>                OpenAI-compatible base URL (env OPENAI_BASE_URL)
  --api-key <key>                 API key (env OPENAI_API_KEY)
  --target <lang>                 Target language (default zh-CN)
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

  let cache = {};
  try {
    cache = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
  } catch { cache = {}; }

  const cacheKey = (text) => createHash('sha1').update(`${engine}|${target}|${text}`).digest('hex');
  const stats = { blocks: 0, translated: 0, cached: 0, failed: 0 };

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

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const out = await googleTranslate(text);
        if (!out || !out.trim()) throw new Error('empty translation');
        cache[key] = out;
        stats.translated += 1;
        await sleep(120);
        return out;
      } catch (err) {
        if (attempt === 3) throw err;
        await sleep(attempt * 1500);
      }
    }
    throw new Error('unreachable');
  }

  async function translateHtml(html) {
    if (engine === 'google') {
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
    stats.blocks += 1;
    if (dryRun || engine === 'none') return;
    try {
      block.zh = await translateHtml(String(block.en));
    } catch (err) {
      stats.failed += 1;
      console.warn(`  ! ${label}: ${err.message}`);
    }
  }

  console.log(`Engine: ${engine}${engine === 'openai' ? ` (${model} @ ${baseUrl})` : ''} · target ${target}`);
  if (engine === 'openai' && !apiKey) {
    console.error('OPENAI_API_KEY is missing.');
    process.exit(1);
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

  for (const cs of exam.caseStudies || []) {
    await ensureBlock(cs.title, `${cs.id} title`);
    await ensureBlock(cs.body, `${cs.id} body`);
  }

  const saveCache = async () => {
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify(cache, null, 0), 'utf8');
  };

  let processed = 0;
  for (const q of exam.questions || []) {
    if (processed >= limit) break;
    processed += 1;
    const before = stats.translated;
    await ensureBlock(q.stem, `q${q.number} stem`);
    for (const c of q.choices || []) await ensureBlock(c.text, `q${q.number} choice ${c.key}`);
    await ensureBlock(q.answer?.text, `q${q.number} answer`);
    await ensureBlock(q.explanation, `q${q.number} explanation`);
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
  console.log(`Questions without zh: ${remaining}`);
  if (dryRun) console.log('Dry run: nothing written.');
  if (stats.failed && !stats.translated) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
