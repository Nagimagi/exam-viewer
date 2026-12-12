/**
 * Parse the "AI-103 187题" style PDF dump into schema v1.
 *
 * The dump is a printed exam: five sections, each with a testlet case study
 * followed by standalone questions, then `Correct Answer:` and a full
 * explanation ("Box 1: ..." for hotspot / drag & drop items).
 */
import { htmlToText } from './html.mjs';

const SECTION_TITLES = [
  'Plan and manage an Azure AI solution',
  'Implement generative AI and agentic solutions',
  'Implement computer vision solutions',
  'Implement text analysis solutions',
  'Implement information extraction solutions',
];

const WATERMARK = /店铺：IT认证考试服务/g;
const HEX_MARK = /^[0-9A-F]{20,}$/;
const PAGE_MARK = /^===== PAGE \d+ =====$/;

const CASE_HEADINGS = new Set([
  'Overview', 'Company Information', 'Existing Environment', 'Identity Environment',
  'Generative Environment', 'Data Environment', 'Problem Statements', 'Requirements',
  'Planned Changes', 'Technical Requirements', 'Security and Compliance Requirements',
  'Business Requirements', 'Scenario',
]);

function cleanLine(line) {
  return line.replace(WATERMARK, '').replace(/\s+$/, '').trim();
}

export function normalizeLines(text) {
  const raw = String(text).split(/\r?\n/).map(cleanLine);
  const lines = [];
  for (let i = 0; i < raw.length; i += 1) {
    const line = raw[i];
    if (!line || HEX_MARK.test(line) || PAGE_MARK.test(line) || line === 'Section: (none)') continue;
    // Re-join lines broken after an existing hyphen ("agent-" + "based").
    if (line.endsWith('-') && /^[a-z0-9]/.test(raw[i + 1] || '')) {
      raw[i + 1] = `${line}${raw[i + 1]}`;
      continue;
    }
    lines.push(line);
  }
  return lines;
}

function isHeading(line) {
  if (CASE_HEADINGS.has(line)) return true;
  if (line.length > 80 || line.endsWith('.') || line.endsWith('?') || line.endsWith('!')) return false;
  if (!/^[A-Z][A-Za-z0-9 ,&/()-]+$/.test(line)) return false;
  return line.split(/\s+/).length <= 5;
}

function isListLine(line) {
  return /^[-*•●]\s+/.test(line) || /^\*->/.test(line);
}

function reflow(lines, { headings = true, breakBefore = [] } = {}) {
  const out = [];
  let para = '';
  const flush = () => { if (para) { out.push(para); para = ''; } };
  for (const line of lines) {
    if (/^Box \d+:|^Scenario:|^Reference:|^Explanation:|^https?:\/\//.test(line)) { flush(); out.push(line); continue; }
    if (breakBefore.some((re) => re.test(line))) { flush(); out.push(line); continue; }
    if (/^\*->/.test(line)) { flush(); out.push(`- ${line.replace(/^\*->\s*/, '')}`); continue; }
    if (headings && isHeading(line)) { flush(); out.push(line); continue; }
    if (isListLine(line)) { flush(); out.push(line.replace(/^[-•●]\s+/, '- ')); continue; }
    para = para ? `${para} ${line}` : line;
  }
  flush();
  return out.join('\n');
}

function parseOptions(lines) {
  const markerOnly = lines.map((line, i) => (/^[A-H]\.\s*$/.test(line) ? i : -1)).filter((i) => i >= 0);

  // Some code-option questions print the text first and the letter after it:
  //   tool_choice={“required”}
  //   A.
  if (markerOnly.length >= 2) {
    const first = markerOnly[0];
    const stemLines = lines.slice(0, Math.max(0, first - 1));
    const choices = markerOnly.map((idx) => ({
      key: lines[idx].trim()[0],
      text: (lines[idx - 1] || '').trim(),
    }));
    return { stemLines, choices };
  }

  const choices = [];
  const stemLines = [];
  let inOptions = false;
  for (const line of lines) {
    if (/^(Hot Area:|Select and Place:)/.test(line)) { inOptions = false; continue; }
    const m = /^([A-H])\.\s*(.*)$/.exec(line);
    if (m) {
      inOptions = true;
      choices.push({ key: m[1], text: m[2].trim() });
      continue;
    }
    if (inOptions) {
      if (/^NOTE:/.test(line)) { inOptions = false; continue; }
      // Wrapped option text.
      const last = choices[choices.length - 1];
      last.text = `${last.text} ${line}`.trim();
    } else {
      stemLines.push(line);
    }
  }
  return { stemLines, choices };
}

const LETTERS = /^[A-H](?:[ ,]+[A-H])*$/;

function parseAnswerLines(tail) {
  const first = tail[0] || '';
  const m = /^Correct Answer:\s*(.*)$/.exec(first);
  let answerRaw = m ? m[1].trim() : '';
  if (!answerRaw && tail[1] && (LETTERS.test(tail[1].trim()) || /^[A-H]{1,6}$/.test(tail[1].trim()))) {
    answerRaw = tail[1].trim();
  }
  const compact = answerRaw.replace(/[ ,]+/g, '');
  const letters = /^[A-H]{1,6}$/.test(compact) ? compact.split('') : [];
  return { letters, answerRaw };
}

function boxValues(explanation) {
  const values = [];
  for (const line of explanation.split('\n')) {
    const m = /^((?:Box|Step) \d+):\s*(.+)$/.exec(line);
    if (m) values.push(`${m[1]}: ${m[2].trim()}`);
  }
  return values;
}

function parseQuestion(lines, meta) {
  let body = lines.slice();
  let type = 'single';
  let marker = '';
  const head = body[0] || '';
  if (/^(HOTSPOT|HOT AREA)$/i.test(head)) { type = 'hotspot'; marker = head; body = body.slice(1); }
  else if (/^DRAG\s*DROP$/i.test(head)) { type = 'dragdrop'; marker = head; body = body.slice(1); }
  else if (/^Multiple choice/i.test(head)) { marker = head; body = body.slice(1); }

  const ansIdx = body.findIndex((l) => /^Correct Answer:/.test(l));
  const contentLines = ansIdx >= 0 ? body.slice(0, ansIdx) : body;
  const tail = ansIdx >= 0 ? body.slice(ansIdx) : [];

  let explanation = '';
  const explIdx = tail.findIndex((l) => /^Explanation\/Reference:/.test(l));
  if (explIdx >= 0) {
    const rest = tail.slice(explIdx + 1);
    const start = rest.findIndex((l) => /^Explanation:/.test(l));
    explanation = reflow(start >= 0 ? rest.slice(start + 1) : rest, { headings: false });
  }

  const { letters, answerRaw } = parseAnswerLines(tail);
  const { stemLines, choices } = parseOptions(contentLines);
  const stem = reflow(stemLines, { headings: false, breakBefore: [/^NOTE:/, /^To answer,/] });

  const boxes = boxValues(explanation);
  const answerText = letters.length ? '' : boxes.join('\n');

  if (!letters.length && type === 'single') type = choices.length ? 'single' : 'hotspot';
  if (letters.length > 1) type = 'multiple';
  if (type === 'dragdrop') type = 'dragdrop';
  if (!type) type = 'single';

  return {
    type,
    marker,
    multi: letters.length > 1,
    stem,
    choices: choices.map((c) => ({ key: c.key, text: c.text })),
    answer: { letters, text: answerText, raw: answerRaw },
    explanation,
    topic: meta.topic,
  };
}

function splitSections(lines) {
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (SECTION_TITLES.includes(lines[i]) && /^Testlet\s+\d+$/i.test(lines[i + 1] || '')) {
      starts.push(i);
    }
  }
  const sections = [];
  for (let s = 0; s < starts.length; s += 1) {
    const from = starts[s];
    const to = starts[s + 1] ?? lines.length;
    sections.push({ title: lines[from], lines: lines.slice(from, to) });
  }
  return sections;
}

function parseSection(section, sectionIndex) {
  const lines = section.lines;
  const caseIdx = lines.findIndex((l) => /^Case Study$/i.test(l));
  const firstQ = lines.findIndex((l) => /^QUESTION\b/.test(l));
  let caseBody = '';
  if (caseIdx >= 0 && firstQ > caseIdx) {
    let body = lines.slice(caseIdx + 1, firstQ);
    const boilerplateEnd = body.findIndex((l) => /return to the question\.?/i.test(l));
    if (boilerplateEnd >= 0 && body.length - boilerplateEnd > 4) body = body.slice(boilerplateEnd + 1);
    caseBody = reflow(body);
  }

  // Question boundaries.
  const qStarts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^QUESTION\b\s*(\d*)$/.exec(lines[i]);
    if (m) qStarts.push({ index: i, num: m[1] ? Number(m[1]) : null, skip: 1 });
  }
  // A "QUESTION" line without its number: the number is on the next line.
  for (const q of qStarts) {
    if (q.num == null) {
      const next = lines[q.index + 1] || '';
      if (/^\d+$/.test(next)) { q.num = Number(next); q.skip = 2; }
    }
  }

  const parsed = [];
  for (let q = 0; q < qStarts.length; q += 1) {
    const start = qStarts[q].index + qStarts[q].skip;
    const end = qStarts[q + 1]?.index ?? lines.length;
    const block = lines.slice(start, end);
    if (!block.length) continue;
    parsed.push({ ...parseQuestion(block, { topic: section.title }), localNumber: qStarts[q].num });
  }

  // The testlet's questions are the leading run numbered 1, 2, 3… until the
  // numbering restarts for the standalone set.
  let caseCount = 0;
  if (parsed.length && parsed[0].localNumber === 1) {
    for (let i = 0; i < parsed.length; i += 1) {
      if (parsed[i].localNumber !== i + 1) break;
      caseCount += 1;
    }
  }

  return {
    title: section.title,
    index: sectionIndex,
    caseStudy: caseBody ? { id: `cs${sectionIndex + 1}`, body: caseBody, questionCount: caseCount } : null,
    questions: parsed.map((q, i) => ({ ...q, caseStudyId: i < caseCount ? `cs${sectionIndex + 1}` : '' })),
  };
}

export function parseExamText(rawText) {
  const lines = normalizeLines(rawText);
  const sections = splitSections(lines).map(parseSection);
  const caseStudies = [];
  const questions = [];
  let number = 0;

  for (const section of sections) {
    if (section.caseStudy) {
      caseStudies.push({
        id: section.caseStudy.id,
        title: { en: section.title, zh: '' },
        body: { en: section.caseStudy.body, zh: '' },
        questionNumbers: [],
      });
    }
    for (const q of section.questions) {
      number += 1;
      q.number = number;
      q.id = `pdf-${number}`;
      q.stemImages = [];
      q.answerImages = [];
      if (q.caseStudyId) {
        const cs = caseStudies.find((c) => c.id === q.caseStudyId);
        if (cs) cs.questionNumbers.push(number);
      }
      questions.push(q);
    }
  }

  return { sections, caseStudies, questions };
}

export function toExamJson({ caseStudies, questions }, meta = {}) {
  const block = (en, zh = '') => ({ en, zh });
  return {
    schemaVersion: 1,
    id: meta.id || 'ai-103',
    code: meta.code || 'AI-103',
    provider: meta.provider || 'Microsoft',
    title: block(meta.title || 'AI-103 Developing AI Apps and Agents on Azure'),
    description: block(meta.description || ''),
    sourceUrl: meta.sourceUrl || '',
    scrapedAt: new Date().toISOString(),
    generator: 'tools/import-pdf.mjs',
    caseStudies: caseStudies.map((cs) => ({
      id: cs.id,
      title: cs.title,
      body: cs.body,
      questionNumbers: cs.questionNumbers,
    })),
    questions: questions.map((q) => ({
      id: q.id,
      number: q.number,
      topic: q.topic,
      type: q.type,
      multi: q.multi,
      caseStudyId: q.caseStudyId || '',
      stem: block(q.stem ? `${q.stem}${(q.stemImages || []).map((src) => `\n<img src="${src}" alt="figure">`).join('')}` : ''),
      choices: q.choices.map((c) => ({ key: c.key, text: block(c.text) })),
      answer: {
        letters: q.answer.letters,
        text: block(q.answer.text),
        images: q.answerImages || [],
      },
      explanation: block(q.explanation),
      votes: [],
    })),
  };
}

export { htmlToText };
