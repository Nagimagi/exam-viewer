/**
 * ExamTopics page → normalized question objects.
 * Kept separate from the network layer so it can be unit-tested against saved HTML.
 */
import {
  decodeEntities,
  htmlToText,
  textWithMap,
  splitHtmlAtTextOffset,
  sanitizeMarkup,
  textBlock,
  commonPrefix,
  trimToSentence,
} from './html.mjs';

const TYPE_MARKER = /^\s*(HOTSPOT|DRAG\s*(?:AND\s*|&\s*)?DROP|Multiple choice|Build List|Select and Place|Hot Area)\s*/i;

export function parseMeta(html) {
  const titleTag = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '';
  const description = /<meta\s+name="description"\s+content="([^"]*)"/i.exec(html)?.[1] || '';
  let title = '';
  const prep = /preparing for\s+(.+?)\.?$/i.exec(decodeEntities(description));
  if (prep) title = prep[1].trim();
  if (!title) title = decodeEntities(titleTag).replace(/\s*[-|].*$/, '').trim();

  return {
    title,
    description: decodeEntities(description),
    currentPage: Number(/Viewing page\s+(\d+)\s+out of/i.exec(html)?.[1] || 1),
    totalPages: Number(/Viewing page\s+\d+\s+out of\s+(\d+)\s+pages?/i.exec(html)?.[1] || 0),
    loginWall: /Create a free account or log in to continue/i.test(html) || /<title>Log In\b/i.test(html),
    questionCount: countCards(html),
  };
}

export function countCards(html) {
  return (html.match(/class="card exam-question-card"/g) || []).length;
}

function splitCards(html) {
  const marker = /<div class="card exam-question-card"/g;
  const starts = [];
  let m;
  while ((m = marker.exec(html))) starts.push(m.index);
  const blocks = [];
  for (let i = 0; i < starts.length; i += 1) {
    blocks.push(html.slice(starts[i], starts[i + 1] ?? html.length));
  }
  return blocks;
}

function innerText(html) {
  return htmlToText(html);
}

function parseChoices(block) {
  const choices = [];
  const re = /<li[^>]*class="[^"]*multi-choice-item[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = re.exec(block))) {
    let inner = m[1];
    const key =
      /data-choice-letter="([A-Z])"/i.exec(inner)?.[1]?.toUpperCase() ||
      /<span[^>]*class="[^"]*multi-choice-letter[^"]*"[^>]*>\s*([A-Z])\s*\.?/i.exec(inner)?.[1]?.toUpperCase() ||
      String.fromCharCode(65 + choices.length);
    inner = inner.replace(/<span[^>]*multi-choice-letter[^>]*>[\s\S]*?<\/span>/gi, ' ');
    inner = inner.replace(/<span[^>]*most-voted-answer-badge[^>]*>[\s\S]*?<\/span>/gi, ' ');
    inner = inner.replace(/<span[^>]*badge[^>]*>[\s\S]*?<\/span>/gi, ' ');
    const text = innerText(inner).trim();
    if (!text) continue;
    choices.push({ key, text: textBlock(text) });
  }
  return choices;
}

function parseVotes(block) {
  const raw = /data-chart="([^"]*)"/i.exec(block)?.[1];
  if (!raw) return [];
  try {
    const parsed = JSON.parse(decodeEntities(raw));
    return Array.isArray(parsed)
      ? parsed
          .map((v) => ({ answer: String(v.answer || ''), percent: Number(v.percent) || 0, votes: Number(v.votes) || 0 }))
          .filter((v) => v.answer)
      : [];
  } catch {
    return [];
  }
}

function parseAnswer(block, id) {
  const start = block.indexOf(`id="ccc${id}"`);
  const scope = start >= 0 ? block.slice(start) : block;
  const strong = /Correct Answer:\s*<\/strong>\s*<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(scope)?.[1] || '';
  const images = [];
  const imgRe = /<img[^>]+src="([^"]+)"/gi;
  let im;
  while ((im = imgRe.exec(strong))) images.push(decodeEntities(im[1]));

  const textPart = htmlToText(strong).trim();
  const letters = Array.from(new Set((textPart.match(/\b[A-Z]\b/g) || []).map((x) => x.toUpperCase()))).sort();
  const remainder = textPart.replace(/\b[A-Z]\b/g, ' ').replace(/\s+/g, ' ').trim();
  const answerText = remainder.length > 3 ? textBlock(sanitizeMarkup(strong)) : textBlock('');

  return {
    letters,
    text: answerText,
    images,
    community: /Community vote currently supports\s*<span>\s*Answer\s*([A-Z])/i.exec(scope)?.[1] || '',
    votes: parseVotes(scope),
  };
}

function parseCard(block) {
  const id = /question-body"\s+data-id="(\d+)"/.exec(block)?.[1] || /data-id="(\d+)"/.exec(block)?.[1] || '';
  const number = Number(/Question #(\d+)/i.exec(block)?.[1] || 0);
  if (!id || !number) return null;
  const topic =
    /question-title-topic[^>]*>\s*Topic\s*([0-9A-Za-z]+)/i.exec(block)?.[1] ||
    /\(Topic:\s*([^)]+)\)/i.exec(block)?.[1]?.trim() ||
    '';
  const stemHtml = /<p class="card-text">([\s\S]*?)<\/p>/i.exec(block)?.[1] || '';
  // Trimmed text from the mapped tokenizer: offsets stay aligned with stemHtml.
  const text = textWithMap(stemHtml).text.trim();
  const marker = TYPE_MARKER.exec(text)?.[1] || '';
  const choices = parseChoices(block);
  const answer = parseAnswer(block, id);
  const discussions = Number(/badge-pill badge-light">\s*(\d+)\s*</.exec(block)?.[1] || 0);

  let type = 'single';
  const markerLower = marker.toLowerCase();
  if (markerLower === 'hotspot' || markerLower === 'hot area') type = 'hotspot';
  else if (markerLower.includes('drag') || markerLower.includes('build list') || markerLower.includes('select and place')) type = 'dragdrop';
  else if (answer.letters.length > 1) type = 'multiple';
  if (!choices.length && answer.images.length && type === 'single') type = 'hotspot';

  return {
    id,
    number,
    topic: String(topic),
    type,
    multi: type === 'multiple' || answer.letters.length > 1,
    marker,
    rawStemHtml: stemHtml,
    text,
    choices,
    answer,
    discussions,
  };
}

export function parsePage(html) {
  const meta = parseMeta(html);
  const questions = splitCards(html).map(parseCard).filter(Boolean);
  return { meta, questions };
}

/* ---------------------------------------------------------- case studies */

export function isCaseStudy(text) {
  const head = text.slice(0, 90);
  return /^\s*(?:(?:HOTSPOT|DRAG\s*(?:AND\s*|&\s*)?DROP|Multiple choice|Build List|Select and Place|Hot Area)\s*)?Case Stud(y|ies)\b/i.test(head);
}

const QUESTION_STARTER =
  /\n(?=(?:You need to|You plan to|You are (?:developing|building|creating|designing|implementing)|You have|What should|Which\b|To complete|NOTE:|HOTSPOT\b|DRAG\s*(?:AND\s*|&\s*)?DROP\b))/gi;

/** Text after the shared exam-tool boilerplate, i.e. the actual scenario. */
const BOILERPLATE_END = /return to the question\.?/i;

export function scenarioText(text) {
  const m = BOILERPLATE_END.exec(text);
  if (!m) return text;
  return text.slice(m.index + m[0].length).replace(/^\s+/, '');
}

/**
 * Two consecutive case-study questions belong together when their scenario text
 * (the part after the shared boilerplate) starts the same way. Comparing the
 * raw text would merge *different* case studies, because the boilerplate is
 * identical everywhere.
 */
function sharedScenario(a, b) {
  const sa = scenarioText(a.coreText);
  const sb = scenarioText(b.coreText);
  if (sa && sb) {
    const shared = commonPrefix([sa, sb]).length;
    if (shared >= 80) return shared;
  }
  const shared = commonPrefix([a.coreText, b.coreText]).length;
  return shared >= 800 ? shared : 0;
}

function findQuestionStart(text) {
  let first = -1;
  let m;
  QUESTION_STARTER.lastIndex = 0;
  while ((m = QUESTION_STARTER.exec(text))) {
    if (m.index < 120) continue;
    if (first < 0) first = m.index;
    const tail = text.slice(m.index);
    if (tail.includes('?')) return m.index;
  }
  return first;
}

function caseTitle(text) {
  const raw =
    /Company Information\s*\n\s*(.+?)(?:\n|$)/i.exec(text)?.[1]?.trim() ||
    /Overview\s*\n\s*(.+?)(?:\n|$)/i.exec(text)?.[1]?.trim() ||
    text.replace(/^Case Stud(y|ies)\s*/i, '').split('\n').filter(Boolean)[0] ||
    '';
  const sentence = raw.match(/^.{10,160}?[.。](?=\s|$)/)?.[0] || raw;
  return sentence.length > 70 ? `${sentence.slice(0, 69)}…` : sentence;
}

/**
 * ExamTopics repeats the full case-study text inside every related question.
 * Consecutive questions that share a long prefix belong to one case study:
 * strip the shared prefix into `caseStudies[]` and keep only the unique stem.
 */
export function attachCaseStudies(questions) {
  // 1. Drop the leading "HOTSPOT" / "Drag and Drop" type marker once.
  for (const q of questions) {
    const markerLength = TYPE_MARKER.exec(q.text)?.[0]?.length || 0;
    q.coreHtml = markerLength ? splitHtmlAtTextOffset(q.rawStemHtml, markerLength)[1] || q.rawStemHtml : q.rawStemHtml;
    q.coreText = textWithMap(q.coreHtml).text.trim();
    q.stemHtml = sanitizeMarkup(q.coreHtml);
    q.caseStudyId = '';
  }

  // 2. Consecutive case-study questions share a long identical prefix.
  const groups = [];
  let current = null;
  for (const q of questions) {
    if (!isCaseStudy(q.coreText)) { current = null; continue; }
    if (current && current[current.length - 1].number === q.number - 1) {
      if (sharedScenario(current[current.length - 1], q) > 0) { current.push(q); continue; }
    }
    current = [q];
    groups.push(current);
  }

  // 3. Move that shared prefix into a case study and keep the unique stem.
  const caseStudies = [];
  for (const group of groups) {
    let prefix = '';
    if (group.length > 1) prefix = trimToSentence(commonPrefix(group.map((q) => q.coreText)));
    if (prefix.length < 250) {
      const start = findQuestionStart(group[0].coreText);
      prefix = start > 120 ? group[0].coreText.slice(0, start) : '';
    }

    const csId = `cs${caseStudies.length + 1}`;
    let bodyHtml = prefix
      ? splitHtmlAtTextOffset(group[0].coreHtml, prefix.length)[0]
      : group[0].coreHtml;

    // Drop the exam-tool boilerplate and the redundant "Case Study" heading.
    const boilerplate = /to return to the question\.?/i.exec(bodyHtml);
    if (boilerplate && boilerplate.index < 3000) {
      const cut = bodyHtml.slice(boilerplate.index + boilerplate[0].length);
      if (cut.length > 200) bodyHtml = cut;
    }
    const headingAt = bodyHtml.search(/Case Stud(y|ies)/i);
    if (headingAt >= 0 && headingAt < 200) {
      bodyHtml = bodyHtml.slice(headingAt).replace(/^Case Stud(y|ies)\s*(<br\s*\/?>)?/i, '');
    }

    caseStudies.push({
      id: csId,
      title: textBlock(caseTitle(htmlToText(bodyHtml))),
      body: textBlock(sanitizeMarkup(bodyHtml)),
      questionNumbers: group.map((q) => q.number),
    });

    for (const q of group) {
      if (!prefix) { q.caseStudyId = csId; continue; }
      const tail = splitHtmlAtTextOffset(q.coreHtml, prefix.length)[1];
      if (tail && htmlToText(tail)) {
        q.caseStudyId = csId;
        q.stemHtml = sanitizeMarkup(tail);
      }
    }
  }

  return { questions, caseStudies };
}
