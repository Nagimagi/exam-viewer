#!/usr/bin/env node
/**
 * Build the full question bank from the printed PDF dump.
 *
 *   node tools/import-pdf.mjs "data/exams/AI-103 187题.pdf"
 *   node tools/import-pdf.mjs <file.pdf> --out data/exams/ai-103.json --text tools/.cache/ai103.txt
 *
 * The PDF is the authoritative full set (187 questions, five case studies,
 * explanations). Text is extracted with pdfjs-dist; images stay in the PDF.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { extractPdfText } from './lib/pdftext.mjs';
import { parseExamText, toExamJson } from './lib/pdfparse.mjs';
import { extractFigures, attachFigures, saveFigures } from './lib/pdfassets.mjs';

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

const pdf = args._[0];
if (!pdf) {
  console.error('Usage: node tools/import-pdf.mjs <file.pdf> [--out data/exams/ai-103.json] [--text cache.txt]');
  process.exit(1);
}

const outFile = path.resolve(ROOT, args.out || path.join('data', 'exams', 'ai-103.json'));

async function main() {
  let text;
  if (args.text) {
    text = await readFile(path.resolve(args.text), 'utf8');
    console.log(`Using extracted text ${args.text}`);
  } else {
    console.log(`Extracting text from ${path.basename(pdf)}`);
    const result = await extractPdfText(path.resolve(pdf), {
      onProgress: (p, total) => console.log(`  ...${p}/${total} pages`),
    });
    text = result.text;
    console.log(`  ${result.totalPages} pages, ${text.length} chars`);
  }

  const parsed = parseExamText(text);

  let figureStats = null;
  if (!args['no-images']) {
    console.log('Extracting figures');
    const { figures, anchors } = await extractFigures(path.resolve(pdf));
    console.log(`  ${figures.length} figures, ${anchors.filter((a) => a.kind === 'question').length} question anchors`);
    const questionAnchors = anchors.filter((a) => a.kind === 'question');
    if (questionAnchors.length !== parsed.questions.length) {
      console.warn(`  ! anchor/question mismatch (${questionAnchors.length} vs ${parsed.questions.length}); skipping figures`);
    } else {
      const byKey = attachFigures(figures, anchors);
      const assetsDir = path.join(ROOT, 'data', 'exams', 'ai-103-assets');
      const saved = await saveFigures(byKey, assetsDir, 'data/exams/ai-103-assets');
      parsed.questions.forEach((q, i) => {
        const entry = saved.get(questionAnchors[i].key);
        if (!entry) return;
        const answer = entry.answer;
        const sameSize = answer.length === 2
          && answer[0].width === answer[1].width
          && answer[0].height === answer[1].height;
        if (sameSize) {
          // The dump prints the answer area twice: untouched, then solved.
          q.stemImages = [...entry.stem.map((f) => f.src), answer[0].src];
          q.answerImages = [answer[1].src];
        } else {
          q.stemImages = entry.stem.map((f) => f.src);
          q.answerImages = answer.map((f) => f.src);
        }
      });
      const withFigures = parsed.questions.filter((q) => q.stemImages.length || q.answerImages.length).length;
      figureStats = { figures: figures.length, questions: withFigures };
    }
  }

  const exam = toExamJson(parsed, {
    sourceUrl: '',
    description: 'Imported from the printed AI-103 PDF dump (187 questions, 5 case studies, explanations).',
  });

  const stats = exam.questions.reduce((acc, q) => {
    acc.types[q.type] = (acc.types[q.type] || 0) + 1;
    if (!q.answer.letters.length && !q.answer.text.en) acc.missingAnswer += 1;
    if (!q.stem.en) acc.emptyStem += 1;
    return acc;
  }, { types: {}, missingAnswer: 0, emptyStem: 0 });

  console.log('');
  console.log(`Sections: ${parsed.sections.length}`);
  console.log(`Questions: ${exam.questions.length} (${JSON.stringify(stats.types)})`);
  console.log(`Case studies: ${exam.caseStudies.length} → questions ${exam.caseStudies.map((c) => c.questionNumbers.length).join(', ')}`);
  console.log(`Questions without an answer: ${stats.missingAnswer}`);
  console.log(`Questions without a stem: ${stats.emptyStem}`);
  const withExplanation = exam.questions.filter((q) => q.explanation.en).length;
  console.log(`Questions with an explanation: ${withExplanation}`);
  if (figureStats) console.log(`Figures: ${figureStats.figures} extracted, used by ${figureStats.questions} questions`);

  await mkdir(path.dirname(outFile), { recursive: true });
  await writeFile(outFile, `${JSON.stringify(exam, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, outFile)}`);
  console.log('\nNext: node tools/build-index.mjs');
}

main().catch((err) => {
  console.error(`Import failed: ${err.message}`);
  process.exitCode = 1;
});
