#!/usr/bin/env node
/**
 * Fill the `zh` side of the PDF-derived bank from the Chinese reference set.
 *
 *   node tools/merge-zh.mjs
 *   node tools/merge-zh.mjs --exam data/exams/ai-103.json --mirror path/to/questions.json
 *
 * Both sources come from the same exam and are grouped by module in the same
 * order, so questions are aligned module-by-module: exact option-set matches
 * are used as anchors, equal-sized gaps are mapped in order, and unequal gaps
 * fall back to a strict fragment/identifier score.
 *
 * The reference text is a Chinese rendition (sometimes paraphrased), not a
 * literal translation. Questions without a confident counterpart keep English.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MIRROR = 'http://exam.cybervoidstar.com/data/questions.json';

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

const examPath = path.resolve(ROOT, args.exam || path.join('data', 'exams', 'ai-103.json'));

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

function identifiers(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\b[A-Za-z][A-Za-z0-9_]{2,}\d\b/g)) out.add(m[0].toLowerCase());
  return out;
}

function mirrorFragments(q) {
  const fragments = new Set();
  if (q.fields) for (const f of q.fields) for (const o of f.options || []) if (o.textEn) fragments.add(o.textEn);
  if (q.statements) for (const s of q.statements) if (s.textEn) fragments.add(s.textEn);
  if (q.items) for (const i of q.items) if (i.textEn) fragments.add(i.textEn);
  for (const m of String(q.answerText || '').matchAll(/[（(]([^）)]*[A-Za-z][^）)]*)[）)]/g)) fragments.add(m[1]);
  return [...fragments].map(norm).filter((x) => x.length >= 8);
}

function mirrorOptions(q) {
  return (q.options || []).map((o) => ({ en: norm(o.textEn), zh: o.text || '', rawEn: o.textEn || '' }));
}

function contentTokens(text) {
  const out = new Set();
  for (const token of norm(text).split(' ')) if (token.length > 3) out.add(token);
  return out;
}

/** Dice coefficient of the significant words, used only for QA reporting. */
function dice(a, b) {
  const A = contentTokens(a);
  const B = contentTokens(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const token of A) if (B.has(token)) shared += 1;
  return (2 * shared) / (A.size + B.size);
}

function optionSignature(options) {
  return options
    .map((o) => norm(o.en || o.textEn || o.text?.en || o.text))
    .filter(Boolean)
    .sort()
    .join('|');
}

const isChoice = (type) => type === 'single' || type === 'multiple';
const isVisual = (type) => type === 'hotspot' || type === 'dragdrop';

function typeCompatible(ourQ, mirQ) {
  if (isChoice(ourQ.type) && isChoice(mirQ.type)) return true;
  if (isVisual(ourQ.type) && !isChoice(mirQ.type)) return true;
  return false;
}

function fragmentScore(ourQ, mirQ) {
  const text = norm(`${ourQ.stem?.en || ''} ${ourQ.answer?.text?.en || ''}`);
  const ids = identifiers(`${ourQ.stem?.en || ''} ${ourQ.answer?.text?.en || ''}`);
  let score = 0;
  let hits = 0;
  for (const fragment of mirrorFragments(mirQ)) {
    if (text.includes(fragment)) { score += fragment.length; hits += 1; }
  }
  let shared = 0;
  for (const id of identifiers(`${mirQ.stem || ''} ${mirQ.answerText || ''}`)) if (ids.has(id)) shared += 1;
  return { score: score + shared * 25, hits, shared };
}

/** Longest strictly increasing subsequence of anchor pairs (by mirror index). */
function monotonicAnchors(pairs) {
  const sorted = pairs.slice().sort((a, b) => a.ours - b.ours);
  const tails = [];
  const prev = new Array(sorted.length).fill(-1);
  for (let i = 0; i < sorted.length; i += 1) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[tails[mid]].mirror < sorted[i].mirror) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = [];
  let k = tails[tails.length - 1];
  while (k >= 0) { out.push(sorted[k]); k = prev[k]; }
  return out.reverse();
}

async function loadMirror() {
  if (args.mirror) {
    const raw = await readFile(path.resolve(args.mirror), 'utf8');
    return JSON.parse(raw);
  }
  try {
    const res = await fetch(DEFAULT_MIRROR, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    const cached = path.join(process.env.TEMP || '.', 'ev_questions.json');
    console.warn(`  ! download failed (${err.message}), trying ${cached}`);
    return JSON.parse(await readFile(cached, 'utf8'));
  }
}

function block(value) {
  if (value == null) return { en: '', zh: '' };
  if (typeof value === 'string') return { en: value, zh: '' };
  return { en: value.en || '', zh: value.zh || '' };
}

async function main() {
  const exam = JSON.parse(await readFile(examPath, 'utf8'));
  const payload = await loadMirror();
  const raw = payload.banks?.[0]?.questions;
  if (!raw || !raw.length) throw new Error('mirror payload has no banks[0].questions');

  const mirrorModules = [...new Set(raw.map((q) => q.module).filter(Boolean))];
  const sections = [...new Set(exam.questions.map((q) => q.topic).filter(Boolean))];
  if (mirrorModules.length !== sections.length) {
    throw new Error(`module/section mismatch: ${mirrorModules.length} vs ${sections.length}`);
  }

  const mapping = new Map(); // our global question number -> mirror question
  const report = [];

  for (let m = 0; m < sections.length; m += 1) {
    const moduleQuestions = raw.filter((q) => q.module === mirrorModules[m]);
    const ourQuestions = exam.questions.filter((q) => q.topic === sections[m]);

    // 1. Unique option-signature anchors.
    const oursBySig = new Map();
    ourQuestions.forEach((q, i) => {
      if (!isChoice(q.type) || q.choices.length < 2) return;
      const sig = optionSignature(q.choices);
      if (!oursBySig.has(sig)) oursBySig.set(sig, []);
      oursBySig.get(sig).push(i);
    });
    const mirBySig = new Map();
    moduleQuestions.forEach((q, i) => {
      if (!isChoice(q.type)) return;
      const sig = optionSignature(mirrorOptions(q));
      if (!sig) return;
      if (!mirBySig.has(sig)) mirBySig.set(sig, []);
      mirBySig.get(sig).push(i);
    });
    const anchors = [];
    for (const [sig, oursIdx] of oursBySig) {
      if (oursIdx.length !== 1) continue;
      const mirIdx = mirBySig.get(sig);
      if (!mirIdx || mirIdx.length !== 1) continue;
      anchors.push({ ours: oursIdx[0], mirror: mirIdx[0] });
    }
    const stable = monotonicAnchors(anchors);
    const oursToMirror = new Map();
    for (const a of stable) oursToMirror.set(a.ours, { mi: a.mirror, kind: 'anchor' });

    // 2. Map equal-sized gaps in order; score unequal gaps.
    const points = [{ ours: -1, mirror: -1 }, ...stable, { ours: ourQuestions.length, mirror: moduleQuestions.length }];
    let fuzzy = 0;
    for (let k = 1; k < points.length; k += 1) {
      const a = points[k - 1];
      const b = points[k];
      const oursGap = [];
      for (let i = a.ours + 1; i < b.ours; i += 1) oursGap.push(i);
      const mirGap = [];
      for (let i = a.mirror + 1; i < b.mirror; i += 1) mirGap.push(i);

      if (oursGap.length === mirGap.length) {
        oursGap.forEach((oi, j) => {
          const mi = mirGap[j];
          const ourQ = ourQuestions[oi];
          const mirQ = moduleQuestions[mi];
          if (typeCompatible(ourQ, mirQ)) oursToMirror.set(oi, { mi, kind: 'order' });
        });
        continue;
      }

      const used = new Set();
      for (const oi of oursGap) {
        let best = null;
        let second = 0;
        for (const mi of mirGap) {
          if (used.has(mi)) continue;
          const ourQ = ourQuestions[oi];
          const mirQ = moduleQuestions[mi];
          if (!typeCompatible(ourQ, mirQ)) continue;
          const { score } = fragmentScore(ourQ, mirQ);
          if (!best || score > best.score) {
            if (best) second = best.score;
            best = { mi, score };
          } else if (score > second) {
            second = score;
          }
        }
        if (best && best.score >= 45 && best.score >= second * 1.5) {
          used.add(best.mi);
          oursToMirror.set(oi, { mi: best.mi, kind: 'fuzzy' });
          fuzzy += 1;
        }
      }
    }

    let mapped = 0;
    for (const [oi, entry] of oursToMirror) {
      const ourQ = ourQuestions[oi];
      const mirQ = moduleQuestions[entry.mi];
      if (!typeCompatible(ourQ, mirQ)) continue;
      mapping.set(ourQ.number, { mir: mirQ, kind: entry.kind });
      mapped += 1;
    }
    report.push({ section: sections[m], ours: ourQuestions.length, mirror: moduleQuestions.length, mapped, anchors: stable.length, fuzzy });
  }

  // 2b. Second pass across modules: an exact, unique option set is unambiguous no
  // matter which module the reference happens to file the question under.
  const usedMirror = new Set([...mapping.values()].map((entry) => entry.mir));
  const freeOursBySig = new Map();
  for (const q of exam.questions) {
    if (mapping.has(q.number) || !isChoice(q.type) || !q.choices?.length) continue;
    const sig = optionSignature(q.choices);
    freeOursBySig.set(sig, [...(freeOursBySig.get(sig) || []), q]);
  }
  const freeMirrorBySig = new Map();
  for (const mir of raw) {
    if (usedMirror.has(mir) || !isChoice(mir.type)) continue;
    const sig = optionSignature(mirrorOptions(mir));
    if (!sig) continue;
    freeMirrorBySig.set(sig, [...(freeMirrorBySig.get(sig) || []), mir]);
  }
  for (const [sig, ourMatches] of freeOursBySig) {
    const mirrorMatches = freeMirrorBySig.get(sig);
    if (ourMatches.length === 1 && mirrorMatches?.length === 1) {
      mapping.set(ourMatches[0].number, { mir: mirrorMatches[0], kind: 'global' });
      usedMirror.add(mirrorMatches[0]);
    }
  }

  // 2c. Visual questions have no option list, so pair the leftovers on shared
  // identifiers and English field/statement wording.
  const freeOursVisual = exam.questions.filter((q) => !mapping.has(q.number) && isVisual(q.type));
  const freeMirrorVisual = raw.filter((mir) => !usedMirror.has(mir) && !isChoice(mir.type));
  for (const ourQ of freeOursVisual) {
    let best = null;
    let second = 0;
    for (const mir of freeMirrorVisual) {
      if (usedMirror.has(mir)) continue;
      const { score } = fragmentScore(ourQ, mir);
      if (!best || score > best.score) {
        if (best) second = best.score;
        best = { mir, score };
      } else if (score > second) {
        second = score;
      }
    }
    if (best && best.score >= 60 && best.score >= second * 2) {
      mapping.set(ourQ.number, { mir: best.mir, kind: 'visual' });
      usedMirror.add(best.mir);
    }
  }

  // 3. Copy Chinese fields.
  let stemZh = 0;
  let choiceZh = 0;
  let answerZh = 0;
  const quality = [];
  for (const q of exam.questions) {
    const entry = mapping.get(q.number);
    if (!entry) continue;
    const mir = entry.mir;
    quality.push({
      number: q.number,
      kind: entry.kind,
      type: `${q.type}/${mir.type}`,
      dice: dice(`${q.stem?.en || ''} ${q.answer?.text?.en || ''}`, `${mir.stem || ''} ${mir.answerText || ''}`),
      sig: isChoice(q.type) && optionSignature(q.choices) === optionSignature(mirrorOptions(mir)),
    });
    q.stem = block(q.stem);
    if (mir.stem) { q.stem.zh = String(mir.stem); stemZh += 1; }

    if (isChoice(q.type) && Array.isArray(mir.options)) {
      const options = mirrorOptions(mir);
      for (const choice of q.choices || []) {
        choice.text = block(choice.text);
        const key = norm(choice.text.en);
        const hit = options.find((o) => o.en === key);
        if (hit?.zh) { choice.text.zh = hit.zh; choiceZh += 1; }
      }
    }

    if (!q.answer) q.answer = { letters: [], text: block(''), images: [] };
    q.answer.text = block(q.answer.text);
    if (!q.answer.text.zh && mir.answerText) {
      q.answer.text.zh = String(mir.answerText);
      answerZh += 1;
    }

    if (mir.analysis) {
      q.explanation = block(q.explanation);
      if (!q.explanation.zh) q.explanation.zh = String(mir.analysis);
    }

    q.zhSource = 'exam.cybervoidstar.com';
  }

  exam.zhSource = {
    name: 'exam.cybervoidstar.com Chinese reference set',
    note: 'Chinese text is a Chinese rendition of the same exam; some questions are paraphrased. Unmatched questions stay English.',
    mergedAt: new Date().toISOString(),
    matchedQuestions: mapping.size,
    totalQuestions: exam.questions.length,
  };

  for (const r of report) {
    console.log(`${r.section}\n  ours ${r.ours} / mirror ${r.mirror} → mapped ${r.mapped} (anchors ${r.anchors}, fuzzy ${r.fuzzy})`);
  }
  console.log(`\nMatched ${mapping.size}/${exam.questions.length} questions`);
  console.log(`Chinese stems: ${stemZh}, choice texts: ${choiceZh}, answer texts: ${answerZh}`);

  if (args.report) {
    const byKind = new Map();
    for (const item of quality) {
      const bucket = byKind.get(item.kind) || { n: 0, dice: 0, sig: 0, low: [] };
      bucket.n += 1;
      bucket.dice += item.dice;
      if (item.sig) bucket.sig += 1;
      if (item.dice < 0.15) bucket.low.push(item.number);
      byKind.set(item.kind, bucket);
    }
    for (const [kind, bucket] of byKind) {
      const low = bucket.low.slice(0, 15).join(',');
      console.log(`  ${kind}: ${bucket.n} pairs · avg dice ${(bucket.dice / bucket.n).toFixed(2)} · same options ${bucket.sig} · low-dice ${low}`);
    }
  }

  if (args['dry-run']) { console.log('Dry run: nothing written.'); return; }
  await writeFile(examPath, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, examPath)}`);
}

main().catch((err) => {
  console.error(`Merge failed: ${err.message}`);
  process.exitCode = 1;
});
