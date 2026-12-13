#!/usr/bin/env node
/**
 * Read the "Answer Area" figures of the visual questions and turn them into
 * answerable hot areas: the option lists come from the image text, the answer
 * from the green highlight, validated against the answer text in the PDF.
 *
 *   node tools/extract-hotarea.mjs                 # write data/exams/ai-103.json
 *   node tools/extract-hotarea.mjs --dry-run --report
 *
 * Needs Windows (Windows.Media.Ocr via tools/lib/ocr.ps1). OCR results are
 * cached in tools/.cache/ocr, so re-runs only pay for new figures.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { decodePng } from './lib/png.mjs';
import { ocrCrops, ocrImages, lineBox } from './lib/ocr.mjs';
import { buildListGroups, findRectangles, insideRect } from './lib/boxes.mjs';
import {
  buildAreas, buildDragAreas, buildVocabulary, bestMatch, clusterOptionLines, correctText, isUsableLabel, tidyLabel,
  findLabel, findStatementRows, findTintedBands, highlightedLines, parseBoxAnswers,
} from './lib/hotarea.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
const stemImage = (q) => (String(q.stem?.en || '').match(/<img src="([^"]+)"/) || [])[1] || '';
const isVisual = (q) => q.type === 'hotspot' || q.type === 'dragdrop';

const exam = JSON.parse(await readFile(examPath, 'utf8'));
const visual = exam.questions.filter(isVisual);

const vocabulary = buildVocabulary([
  ...exam.questions.map((q) => `${q.stem?.en || ''} ${q.answer?.text?.en || ''} ${q.explanation?.en || ''}`),
  ...exam.questions.flatMap((q) => (q.choices || []).map((c) => c.text?.en || '')),
  ...(exam.caseStudies || []).map((c) => c.body?.en || ''),
]);

const pictureCache = new Map();
async function pictureOf(file) {
  const absolute = path.resolve(ROOT, file);
  if (!pictureCache.has(absolute)) pictureCache.set(absolute, decodePng(await readFile(absolute)));
  return pictureCache.get(absolute);
}

const files = new Set();
for (const q of visual) {
  if (stemImage(q)) files.add(path.resolve(ROOT, stemImage(q)));
  for (const p of q.answer?.images || []) files.add(path.resolve(ROOT, p));
}
const images = [...files];
const ocrScale = Number(args.scale) || 3;
console.log(`OCR over ${images.length} figure(s) at ${ocrScale}x…`);
const ocr = images.length ? await ocrImages(images, { scale: ocrScale }) : {};

const report = [];
for (const q of visual) {
  const answerFigures = (q.answer?.images || []).map((p) => path.resolve(ROOT, p));
  const stemFigure = stemImage(q) ? path.resolve(ROOT, stemImage(q)) : '';
  const candidates = answerFigures.length ? answerFigures : stemFigure ? [stemFigure] : [];
  const pdfBoxes = parseBoxAnswers(q.answer?.text?.en);

  if (!candidates.length) {
    q.hotAreas = {
      kind: 'text',
      areas: pdfBoxes.map((box, index) => ({
        label: box.label || `Box ${index + 1}`,
        options: [],
        answer: box.text,
        source: 'pdf',
      })),
    };
    report.push({ number: q.number, type: q.type, kind: 'text', areas: q.hotAreas.areas.length, note: 'no figure' });
    continue;
  }

  const scored = [];
  for (const file of candidates) {
    const picture = await pictureOf(file);
    scored.push({ file, picture, bands: findTintedBands(picture) });
  }
  const target = scored.sort((a, b) => b.bands.length - a.bands.length)[0];
  const lines = ocr[target.file] || [];
  const highlighted = highlightedLines(lines, target.bands);
  const body = lines.filter((line) => !/^\s*answer\s*area\s*$/i.test(line.text));

  // "For each statement, select Yes or No" tables: statements come from the
  // figure, the answers from the PDF text.
  const statementFigure = [target.file, ...answerFigures, stemFigure]
    .filter(Boolean)
    .map((file) => ({ file, rows: findStatementRows(ocr[file] || []) }))
    .find((item) => item.rows && item.rows.length >= 2
      && (!pdfBoxes.length || item.rows.length === pdfBoxes.length));
  if (statementFigure) {
    const areas = statementFigure.rows.map((row, index) => {
      const answerText = pdfBoxes[index]?.text || '';
      const match = bestMatch(answerText, ['Yes', 'No']);
      return {
        label: vocabulary ? correctText(row, vocabulary) : row,
        options: ['Yes', 'No'],
        answer: match && match.score >= 0.6 ? match.candidate : '',
        source: match && match.score >= 0.6 ? 'pdf' : 'none',
      };
    });
    q.hotAreas = { kind: 'statements', areas };
    report.push({
      number: q.number, kind: 'statements', areas: areas.length,
      figure: path.basename(statementFigure.file),
      sources: areas.map((area) => area.source).join(','),
    });
    continue;
  }

  // A highlighted row the page pass dropped (usually a single character such as
  // "0") is re-read from a tight crop at a higher scale.
  const missingBands = target.bands.filter((band) => ![...highlighted].some((index) => {
    const box = lineBox(lines[index]);
    return box.y < band.y1 && box.y + box.h > band.y0;
  }));
  let recovered = [];
  if (missingBands.length) {
    const jobs = missingBands.flatMap((band) => ['normal', 'gray'].map((mode) => ({
      path: target.file,
      x: Math.max(0, band.x0 - 4),
      y: Math.max(0, band.y0 - 6),
      w: band.x1 - band.x0 + 8,
      h: band.y1 - band.y0 + 12,
      scale: 8,
      mode,
    })));
    const texts = await ocrCrops(jobs);
    recovered = missingBands.map((band, i) => ({
      band,
      text: (texts[i * 2] || texts[i * 2 + 1] || '').replace(/\s+/g, ' ').trim(),
    }));
  }

  if (q.type === 'dragdrop') {
    const poolFile = stemFigure || target.file;
    const poolPicture = await pictureOf(poolFile);
    const poolLines = ocr[poolFile] || [];
    // Option tiles sit in the left column and may hold wrapped lines.
    const leftRects = findRectangles(poolPicture, { threshold: 190 })
      .filter((rect) => rect.x1 < poolPicture.width * 0.6 && rect.x1 - rect.x0 >= 80)
      .filter((rect, i, all) => !all.slice(0, i).some((other) => Math.abs(other.x0 - rect.x0) <= 4
        && Math.abs(other.y0 - rect.y0) <= 4));
    const tileTexts = leftRects
      .map((tile) => poolLines
        .filter((line) => insideRect(lineBox(line), tile, 4))
        .sort((a, b) => lineBox(a).y - lineBox(b).y)
        .map((line) => line.text)
        .join(' ')
        .trim())
      .filter(Boolean);
    const pool = tileTexts.length
      ? tileTexts
      : poolLines.filter((line) => lineBox(line).x < poolPicture.width / 2).map((line) => line.text);
    const areas = buildDragAreas({ pool, pdfAnswers: pdfBoxes, vocabulary });
    q.hotAreas = { kind: 'dragdrop', areas };
    report.push({
      number: q.number, kind: 'dragdrop', areas: areas.length, pool: pool.length,
      sources: areas.map((area) => area.source).join(','), figure: path.basename(poolFile),
    });
    continue;
  }

  const rectangles = findRectangles(target.picture, { threshold: 190 });
  let groups = buildListGroups(rectangles, body);
  let kind = 'boxes';
  if (groups.length < pdfBoxes.length) {
    const clusters = clusterOptionLines(body, { minSize: 2 }).filter((cluster) => {
      const codeLike = cluster.options.filter((text) => /[:=]\s*$|[:=]\s|\{\(|\(\)|^\s*[a-z_]+\s*:/.test(text)).length;
      return codeLike <= cluster.options.length / 2;
    });
    if (clusters.length > groups.length) {
      groups = clusters.map((cluster) => ({
        x: cluster.x, y: cluster.y, bottom: cluster.bottom, lines: cluster.lines,
      }));
      kind = 'clusters';
    }
  }
  const outsideLines = body.filter((line, index) => !groups.some((group) => group.lines.includes(index))
    && !/^\s*answer\s*area\s*$/i.test(line.text));

  const areas = buildAreas({
    groups,
    lines: body,
    highlighted,
    pdfAnswers: pdfBoxes,
    vocabulary,
    outsideLines,
  });

  // Answers the OCR pass could not see come from the recovered highlighted rows.
  for (const area of areas) {
    if (area.answer) continue;
    const match = recovered.find((item) => item.text);
    if (!match) continue;
    if (!area.options.includes(match.text)) area.options.push(match.text);
    area.answer = match.text;
    area.source = 'highlight-crop';
    match.text = '';
  }

  for (const [index, area] of areas.entries()) {
    if (!/^Box \d+$/.test(area.label)) continue;
    const group = groups[index];
    if (!group) continue;
    const label = findLabel({ x: group.x, y: group.y, bottom: group.bottom, lines: [] }, outsideLines);
    if (!label) continue;
    const cleaned = vocabulary ? correctText(tidyLabel(label), vocabulary, { loose: true }) : tidyLabel(label);
    if (isUsableLabel(cleaned)) area.label = tidyLabel(cleaned);
  }

  q.hotAreas = { kind: 'hotspot', areas };
  report.push({
    number: q.number, kind, areas: areas.length, figure: path.basename(target.file),
    sources: areas.map((area) => area.source).join(','),
    options: areas.map((area) => area.options.length).join(','),
    recovered: recovered.filter((item) => item.text).length,
  });
}

const totals = { pdf: 0, highlight: 0, 'highlight-crop': 0, 'pdf-unverified': 0, none: 0 };
let withOptions = 0;
let withoutAnswer = 0;
for (const q of visual) {
  for (const area of q.hotAreas?.areas || []) {
    totals[area.source] = (totals[area.source] || 0) + 1;
    if (!area.answer) withoutAnswer += 1;
    if (area.options.length >= 2) withOptions += 1;
  }
}

console.log('');
for (const row of report) {
  const extra = row.options ? `opts=${row.options}` : row.pool ? `pool=${row.pool}` : '';
  console.log(`  q${String(row.number).padStart(3)} ${String(row.kind).padEnd(9)} areas=${String(row.areas).padStart(2)} ${String(row.sources || '').padEnd(22)} ${extra} ${row.note || ''}`);
}
console.log('');
console.log(`visual ${visual.length} · areas with options ${withOptions} · pdf ${totals.pdf} · highlight ${totals.highlight} · crop ${totals['highlight-crop']} · unverified ${totals['pdf-unverified']} · none ${totals.none} · missing answer ${withoutAnswer}`);

if (args.report) {
  await mkdir(path.join(ROOT, 'tools', '.cache'), { recursive: true });
  const reportPath = path.join(ROOT, 'tools', '.cache', 'hotarea-report.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`report: ${path.relative(ROOT, reportPath)}`);
}

if (args['dry-run']) {
  console.log('Dry run: nothing written.');
} else {
  await writeFile(examPath, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, examPath)}`);
}

