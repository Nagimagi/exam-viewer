/**
 * Helpers for turning OCR output of "Answer Area" figures into structured
 * hot-area questions: option lists per dropdown, plus the highlighted answers.
 */

/** Green-ish fill Microsoft uses to mark the correct option in answer figures. */
export function isHighlightPixel(r, g, b) {
  return g - r >= 12 && g - b >= 12 && Math.abs(r - b) <= 14 && g >= 195;
}

/**
 * Horizontal bands of highlighted rows. `minRowPixels` filters out antialiasing
 * and stray pixels in screenshots.
 */
export function findTintedBands(image, { minRowPixels = 20 } = {}) {
  const { width, height, data } = image;
  const rowCount = new Int32Array(height);
  const rowMinX = new Int32Array(height).fill(-1);
  const rowMaxX = new Int32Array(height).fill(-1);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      if (!isHighlightPixel(data[i], data[i + 1], data[i + 2])) continue;
      rowCount[y] += 1;
      if (rowMinX[y] < 0) rowMinX[y] = x;
      rowMaxX[y] = x;
    }
  }

  const bands = [];
  let start = -1;
  for (let y = 0; y <= height; y += 1) {
    const on = y < height && rowCount[y] >= minRowPixels;
    if (on && start < 0) start = y;
    if (!on && start >= 0) {
      let x0 = Infinity;
      let x1 = -Infinity;
      for (let k = start; k < y; k += 1) {
        x0 = Math.min(x0, rowMinX[k]);
        x1 = Math.max(x1, rowMaxX[k]);
      }
      bands.push({ y0: start, y1: y - 1, x0, x1 });
      start = -1;
    }
  }
  return bands;
}

export function lineBox(line) {
  const words = line.words || [];
  if (!words.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x0 = Math.min(...words.map((w) => w.x));
  const y0 = Math.min(...words.map((w) => w.y));
  const x1 = Math.max(...words.map((w) => w.x + w.w));
  const y1 = Math.max(...words.map((w) => w.y + w.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function verticalOverlap(a, b) {
  const top = Math.max(a.y, b.y0);
  const bottom = Math.min(a.y + a.h, b.y1);
  return Math.max(0, bottom - top);
}

/** OCR line indexes whose box sits inside a highlight band. */
export function highlightedLines(lines, bands) {
  const out = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const box = lineBox(lines[i]);
    if (box.h <= 0) continue;
    for (const band of bands) {
      if (verticalOverlap(box, band) >= box.h * 0.5) { out.add(i); break; }
    }
  }
  return out;
}

/**
 * Group option lines: a dropdown list is a run of lines that share a left edge
 * and sit right under each other. Labels, headings and code lines break a run
 * because they start at a different x or are further away.
 */
export function clusterOptionLines(lines, { xTolerance = 12, maxGap = 16, minSize = 2 } = {}) {
  const indexed = lines
    .map((line, index) => ({ index, box: lineBox(line), text: String(line.text || '').trim() }))
    .filter((item) => item.text)
    .sort((a, b) => a.box.y - b.box.y);

  const clusters = [];
  let current = null;
  for (const item of indexed) {
    if (current) {
      const last = current.items[current.items.length - 1];
      const gap = item.box.y - (last.box.y + last.box.h);
      const sameLeft = Math.abs(item.box.x - current.x) <= xTolerance;
      if (sameLeft && gap <= maxGap) {
        current.items.push(item);
        continue;
      }
    }
    current = { x: item.box.x, items: [item] };
    clusters.push(current);
  }

  return clusters
    .filter((cluster) => cluster.items.length >= minSize)
    .map((cluster) => ({
      x: cluster.x,
      y: Math.min(...cluster.items.map((i) => i.box.y)),
      bottom: Math.max(...cluster.items.map((i) => i.box.y + i.box.h)),
      lines: cluster.items.map((i) => i.index),
      options: cluster.items.map((i) => i.text),
    }))
    .sort((a, b) => a.y - b.y);
}

/** Closest line above the cluster that starts to the left of it: the field label. */
export function findLabel(cluster, lines, { maxDistance = 48 } = {}) {
  let best = null;
  lines.forEach((line, index) => {
    const box = lineBox(line);
    const text = String(line.text || '').trim();
    if (!text) return;
    if (index != null && cluster.lines.includes(index)) return;
    if (box.x + box.w > cluster.x + 6) return;
    const gap = cluster.y - (box.y + box.h);
    if (gap < -4 || gap > maxDistance) return;
    if (!best || gap < best.gap) best = { gap, text, index };
  });
  return best ? best.text : '';
}

/** `Box 1: Standard` / `Step 2: ...` lines from the PDF answer text. */
export function parseBoxAnswers(text) {
  const out = [];
  const pattern = /^(Box|Step)\s*(\d+)\s*[:：]\s*(.+)$/gim;
  let match;
  while ((match = pattern.exec(String(text || ''))) !== null) {
    out.push({ label: `${match[1]} ${match[2]}`, order: Number(match[2]), text: match[3].trim() });
  }
  return out.sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label));
}

export function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bigrams(value) {
  const text = normalizeText(value).replace(/\s+/g, ' ');
  const out = new Map();
  for (let i = 0; i < text.length - 1; i += 1) {
    const key = text.slice(i, i + 2);
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

/** Dice coefficient over character bigrams, 0..1. */
export function similarity(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ga = bigrams(na);
  const gb = bigrams(nb);
  let shared = 0;
  let total = 0;
  for (const [key, count] of ga) {
    total += count;
    const other = gb.get(key) || 0;
    shared += Math.min(count, other);
  }
  for (const count of gb.values()) total += count;
  return total ? (2 * shared) / total : 0;
}

export function bestMatch(text, candidates) {
  let best = null;
  for (const candidate of candidates) {
    const score = similarity(text, candidate);
    if (!best || score > best.score) best = { candidate, score };
  }
  return best;
}

/* ------------------------------------------------------------- clean text */

function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  let previous = Array.from({ length: cols }, (_, j) => j);
  for (let i = 1; i < rows; i += 1) {
    const current = [i];
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[cols - 1];
}

/** Vocabulary of the bank itself, used to repair OCR slips like `Toot`→`Tool`. */
export function buildVocabulary(texts) {
  const counts = new Map();
  for (const text of texts) {
    for (const raw of String(text || '').match(/[A-Za-z][A-Za-z0-9_'-]+/g) || []) {
      const word = raw.replace(/^[-']+|[-']+$/g, '');
      const key = word.toLowerCase();
      if (word.length < 2) continue;
      // Two-letter words only count when they are acronyms such as AI or VM.
      if (word.length === 2 && word !== word.toUpperCase()) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return counts;
}

const DIGIT_TO_LETTER = { 0: ['o'], 1: ['l', 'i'], 2: ['z'], 5: ['s'], 6: ['g'], 8: ['b'] };

/** Repair `A1` → `AI`, `0f` → `of` and similar OCR digit/letter swaps. */
function fixConfusables(word, vocabulary) {
  if (!/\d/.test(word)) return '';
  const lower = word.toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    const replacements = DIGIT_TO_LETTER[lower[i]];
    if (!replacements) continue;
    for (const replacement of replacements) {
      const candidate = lower.slice(0, i) + replacement + lower.slice(i + 1);
      if (!vocabulary.has(candidate)) continue;
      const cased = word === word.toUpperCase()
        ? candidate.toUpperCase()
        : candidate;
      return cased;
    }
  }
  return '';
}

/**
 * Repair a word that does not occur in the corpus but is one or two edits away
 * from a frequent word. The default limit is one edit for short words, two for
 * longer ones; `loose` allows two edits everywhere, which is only used for
 * prose (labels, statements) where a wrong repair cannot change an answer.
 */
const SUFFIXES = ['s', 'es', 'ed', 'ing', 'ly'];

function hasKnownStem(lower, vocabulary) {
  for (const suffix of SUFFIXES) {
    if (!lower.endsWith(suffix) || lower.length - suffix.length < 3) continue;
    if (vocabulary.has(lower.slice(0, -suffix.length))) return true;
  }
  return false;
}

export function correctWord(word, vocabulary, { loose = false } = {}) {
  if (!word) return word;
  const lower = word.toLowerCase();
  if (vocabulary.has(lower)) return word;
  // Inflected forms of a known word are real words ("chats", "filters").
  if (hasKnownStem(lower, vocabulary)) return word;

  if (/[^A-Za-z]/.test(word)) {
    const fixed = fixConfusables(word, vocabulary);
    if (fixed) return fixed;
    if (!/^[A-Za-z]+$/.test(word)) return word;
  }
  if (word.length < 3) return word;

  const limit = loose || word.length >= 6 ? 2 : 1;
  let best = null;
  for (const [candidate, count] of vocabulary) {
    if (count < 2) continue;
    if (candidate.length < 4) continue;
    if (Math.abs(candidate.length - lower.length) > 1) continue;
    if (candidate[0] !== lower[0]) continue;
    // Plurals are real words: never trade "filters" for "filter" or back.
    if (lower.replace(/s$/, '') === candidate || candidate.replace(/s$/, '') === lower) continue;
    // Acronyms (ICS, AI) are not typo targets for ordinary words.
    if (candidate === candidate.toUpperCase() && word !== word.toUpperCase()) continue;
    const distance = editDistance(lower, candidate);
    if (distance > limit) continue;
    // Two-edit repairs need a shared start, otherwise "chats" becomes "costs";
    // long words may still share only the first letter ("Dtagnosttc").
    if (distance >= 2 && lower.slice(0, 2) !== candidate.slice(0, 2) && lower.length < 9) continue;
    if (!best || distance < best.distance || (distance === best.distance && count > best.count)) {
      best = { candidate, distance, count };
    }
  }
  if (!best) return word;

  const fixed = best.candidate;
  return word[0] === word[0].toUpperCase()
    ? fixed.charAt(0).toUpperCase() + fixed.slice(1)
    : fixed;
}

const HEX_LIKE = /^(?:[a-z]+\/)?[0-9a-fA-FOoIl-]{8,}$/;

export function correctText(text, vocabulary, { loose = false } = {}) {
  return String(text || '')
    .split(/(\s+)/)
    .map((token) => {
      if (!token.trim()) return token;
      const trailing = token.match(/[.,;:]+$/)?.[0] || '';
      let word = trailing ? token.slice(0, -trailing.length) : token;

      // GUIDs and hashes: only 0/1/O/l/I get confused, and no vocabulary helps.
      if (HEX_LIKE.test(word) && /[OoIl]/.test(word)) {
        const fixed = word.replace(/O/g, '0').replace(/[oI]/g, '0').replace(/l/g, '1');
        if (HEX_LIKE.test(fixed)) word = fixed;
      } else if (vocabulary) {
        word = correctWord(word, vocabulary, { loose });
      }
      return word + trailing;
    })
    .join('');
}

/* ------------------------------------------------------------- assembling */

function cleanOptionText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^[•·*\-–—\s]+/, '')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

/** Labels taken from code figures ("type: l.", "condition :") are not useful. */
export function isUsableLabel(text) {
  const value = cleanOptionText(text);
  if (value.length < 4 || value.length > 90) return false;
  if (/[={}();"]/.test(value)) return false;
  if (/^[a-z_]+\s*:/.test(value)) return false;
  if (/(^|\s)\S{1,2}\s*[:.]$/.test(value)) return false;
  if (/[.]$/.test(value)) return false;
  return /[a-z]{3}/i.test(value);
}

/** Drop the dropdown-arrow leftovers OCR picks up after a field label. */
export function tidyLabel(text) {
  return cleanOptionText(text)
    .replace(/[\s:|.]+$/, '')
    .replace(/\s+[a-z]\s*$/i, '')
    .replace(/\s*[:：]\s*$/, '')
    .trim();
}

/**
 * Turn detection results into one area per dropdown.
 *
 * `groups` are option runs (from box borders or OCR clustering), `lines` the OCR
 * output of the figure, `highlighted` the line indexes covered by a green band,
 * and `pdfAnswers` the `Box N: ...` lines parsed from the PDF text. The PDF text
 * breaks ties because it is exact; the highlight is used when it is missing.
 */
export function buildAreas({ groups, lines, highlighted, pdfAnswers = [], vocabulary = null, outsideLines = [] }) {
  const areas = [];
  const boxOf = (line) => {
    const words = line.words || [];
    if (!words.length) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...words.map((w) => w.x));
    const y0 = Math.min(...words.map((w) => w.y));
    const x1 = Math.max(...words.map((w) => w.x + w.w));
    const y1 = Math.max(...words.map((w) => w.y + w.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  groups.forEach((group, index) => {
    const options = group.lines
      .map((lineIndex) => ({
        text: cleanOptionText(lines[lineIndex].text),
        highlighted: highlighted.has(lineIndex),
      }))
      .filter((option) => option.text);

    const label = findLabel({ x: group.x, y: group.y, bottom: group.bottom, lines: [] }, outsideLines)
      || `Box ${index + 1}`;
    const pdfAnswer = pdfAnswers[index]?.text || '';
    const highlightedText = (options.find((option) => option.highlighted) || {}).text || '';

    let answer = '';
    let source = 'none';
    if (pdfAnswer) {
      const match = bestMatch(pdfAnswer, options.map((option) => option.text));
      if (match && match.score >= 0.8) {
        answer = match.candidate;
        source = 'pdf';
      }
    }
    if (!answer && highlightedText) {
      answer = highlightedText;
      source = 'highlight';
    }

    const texts = options.map((option) => option.text);
    if (pdfAnswer && !answer) {
      texts.push(cleanOptionText(pdfAnswer));
      answer = cleanOptionText(pdfAnswer);
      source = 'pdf-unverified';
    }

    const corrected = vocabulary ? texts.map((text) => correctText(text, vocabulary)) : texts;
    const correctedAnswer = vocabulary && answer ? correctText(answer, vocabulary) : answer;
    const rawLabel = tidyLabel(label);
    const cleanedLabel = vocabulary ? correctText(rawLabel, vocabulary, { loose: true }) : rawLabel;

    areas.push({
      label: isUsableLabel(cleanedLabel) ? cleanedLabel : `Box ${index + 1}`,
      options: corrected,
      answer: correctedAnswer,
      highlighted: options.some((option) => option.highlighted),
      source,
    });
  });

  return areas;
}

/**
 * "For each statement, select Yes or No" tables: the left column holds the
 * statements (often wrapped over two lines) and the right columns are Yes/No.
 * Returns the statement texts in reading order, or null when the figure is not
 * such a table.
 */
export function findStatementRows(lines) {
  const boxOf = (line) => {
    const words = line.words || [];
    if (!words.length) return { x: 0, y: 0, w: 0, h: 0 };
    const x0 = Math.min(...words.map((w) => w.x));
    const y0 = Math.min(...words.map((w) => w.y));
    const x1 = Math.max(...words.map((w) => w.x + w.w));
    const y1 = Math.max(...words.map((w) => w.y + w.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  const yes = lines.find((line) => /^yes$/i.test(String(line.text).trim()));
  const no = lines.find((line) => /^no$/i.test(String(line.text).trim()));
  if (!yes || !no) return null;
  const yesBox = boxOf(yes);
  const noBox = boxOf(no);
  if (Math.abs(yesBox.y - noBox.y) > 10) return null;

  const columnLeft = Math.min(yesBox.x, noBox.x);
  const body = lines
    .map((line) => ({ text: String(line.text).trim(), box: boxOf(line) }))
    .filter((item) => item.text
      && item.box.x + item.box.w < columnLeft - 8
      && item.box.y > yesBox.y + yesBox.h - 4
      && !/^statements?$/i.test(item.text))
    .sort((a, b) => a.box.y - b.box.y);

  if (!body.length) return null;

  const rows = [];
  let current = null;
  for (const item of body) {
    if (current) {
      const last = current[current.length - 1];
      const gap = item.box.y - (last.box.y + last.box.h);
      if (gap <= 7) { current.push(item); continue; }
    }
    current = [item];
    rows.push(current);
  }

  return rows.map((row) => row.map((item) => item.text).join(' '));
}

/** Drag-and-drop: one shared option pool, one answer per PDF box. */
export function buildDragAreas({ pool, pdfAnswers = [], vocabulary = null }) {
  const options = pool.map((text) => cleanOptionText(text)).filter(Boolean);
  const corrected = vocabulary ? options.map((text) => correctText(text, vocabulary)) : options;

  return pdfAnswers.map((box, index) => {
    const match = bestMatch(box.text, corrected);
    let answer = '';
    let source = 'none';

    if (match && match.score >= 0.7) {
      answer = match.candidate;
      source = 'pdf';
    } else {
      // The PDF often appends the explanation to the answer, so the option is a
      // prefix of the answer text.
      const target = normalizeText(box.text);
      const prefix = corrected
        .filter((option) => normalizeText(option).length >= 10 && target.startsWith(normalizeText(option)))
        .sort((a, b) => b.length - a.length)[0];
      if (prefix) {
        answer = prefix;
        source = 'pdf';
      }
    }

    if (!answer) {
      answer = cleanOptionText(box.text).split(/(?<=[.!?])\s/)[0];
      source = 'pdf-unverified';
    }

    return {
      label: box.label || `Box ${index + 1}`,
      options: corrected,
      answer: vocabulary ? correctText(answer, vocabulary) : answer,
      source,
    };
  });
}
