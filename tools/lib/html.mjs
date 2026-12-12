/**
 * Small dependency-free HTML helpers for the ExamTopics → JSON importer.
 * The source markup is regular enough that a few well-tested regexes are more
 * predictable (and far lighter) than shipping a DOM parser.
 */

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  hellip: '…', copy: '©', reg: '®', trade: '™', deg: '°', middot: '·',
  bull: '•', eacute: 'é', egrave: 'è', uuml: 'ü', ouml: 'ö', auml: 'ä',
  times: '×', divide: '÷', le: '≤', ge: '≥', ne: '≠', rarr: '→', larr: '←',
};

function safeFromCodePoint(code) {
  try { return String.fromCodePoint(code); } catch { return ''; }
}

export function decodeEntities(input) {
  if (input == null) return '';
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (m, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : m;
    });
}

export function stripTags(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ''));
}

const ENTITY_RE = /^(?:&#x([0-9a-f]+);|&#(\d+);|&([a-z][a-z0-9]+);)/i;

/**
 * Flatten markup to normalized text and remember where every output character
 * came from, so a text offset can be mapped back to an HTML offset.
 */
export function textWithMap(html) {
  const src = String(html ?? '');
  const tokens = src.match(/<[^>]+>|[^<]+/g) || [];
  const positions = [];
  let out = '';
  let htmlPos = 0;

  const push = (ch, pos) => { out += ch; positions.push(pos); };
  const pushNewline = (pos) => {
    if (!out) return;
    if (out.endsWith('\n')) return;
    push('\n', pos);
  };

  for (const token of tokens) {
    const base = htmlPos;
    htmlPos += token.length;
    if (token.startsWith('<')) {
      const name = /^<\/?([a-z][a-z0-9-]*)/i.exec(token)?.[1]?.toLowerCase() || '';
      if (/^<br\b/i.test(token)) pushNewline(base);
      else if (/^<\/(p|div|li|tr|h[1-6]|blockquote|figure)>$/i.test(token)) pushNewline(base);
      else if (/^<li\b/i.test(token)) { pushNewline(base); }
      continue;
    }

    let i = 0;
    while (i < token.length) {
      const ch = token[i];
      if (ch === '&') {
        const m = ENTITY_RE.exec(token.slice(i));
        if (m) {
          const decoded = decodeEntities(m[0]);
          for (const c of decoded) push(c, base + i);
          i += m[0].length;
          continue;
        }
      }
      if (/\s/.test(ch)) {
        let j = i;
        while (j < token.length && /\s/.test(token[j])) j += 1;
        // A whitespace run becomes a single space, but never after a newline.
        if (!out.endsWith(' ') && !out.endsWith('\n')) push(' ', base + i);
        i = j;
        continue;
      }
      push(ch, base + i);
      i += 1;
    }
  }
  return { text: out, positions };
}

export function htmlToText(html) {
  const { text } = textWithMap(html);
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Split HTML at a text offset (computed against htmlToText output). */
export function splitHtmlAtTextOffset(html, offset) {
  const src = String(html ?? '');
  const { text, positions } = textWithMap(src);
  const lead = text.length - text.trimStart().length;
  const index = Math.max(0, Math.min(positions.length - 1, lead + offset));
  const cut = positions[index];
  if (cut == null) return [src, ''];
  return [src.slice(0, cut), src.slice(cut)];
}

/** Build `{en}` blocks from scraped markup. */
export function textBlock(html) {
  const value = String(html ?? '').trim();
  return value ? { en: sanitizeMarkup(value), zh: '' } : { en: '', zh: '' };
}

const KEEP_TAGS = new Set(['br', 'p', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'sup', 'sub', 'ul', 'ol', 'li', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'code', 'pre', 'blockquote', 'hr', 'a', 'figure', 'figcaption']);

/** Keep only structural/safe markup for the viewer. */
export function sanitizeMarkup(html) {
  let s = String(html ?? '');
  s = s.replace(/<(script|style|iframe|object|embed|template|noscript)\b[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<\/?([a-z][a-z0-9-]*)\b([^>]*)>/gi, (match, tag, attrs) => {
    const name = tag.toLowerCase();
    if (!KEEP_TAGS.has(name)) return '';
    if (name === 'img') {
      const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '';
      const alt = /\balt\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] || '';
      const width = /\bwidth\s*=\s*["']?(\d+)["']?/i.exec(attrs)?.[1] || '';
      const height = /\bheight\s*=\s*["']?(\d+)["']?/i.exec(attrs)?.[1] || '';
      if (!/^https?:\/\//i.test(src) && !/^data:image\//i.test(src) && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(src)) return '';
      const dimension = `${width ? ` width="${width}"` : ''}${height ? ` height="${height}"` : ''}`;
      return `<img src="${src.replace(/"/g, '&quot;')}" alt="${alt.replace(/"/g, '&quot;')}"${dimension}>`;
    }
    if (name === 'a') {
      const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '';
      return /^https?:\/\//i.test(href) ? `<a href="${href.replace(/"/g, '&quot;')}">` : '<span>';
    }
    if (match.startsWith('</')) return `</${name}>`;
    return `<${name}>`;
  });
  s = s.replace(/<span>\s*<\/span>/gi, '');
  s = s.replace(/^(?:\s|<br\s*\/?>)+/i, '');
  s = s.replace(/(?:\s|<br\s*\/?>)+$/i, '');
  return s.trim();
}

export function commonPrefix(strings) {
  if (!strings.length) return '';
  let prefix = strings[0];
  for (const s of strings.slice(1)) {
    let i = 0;
    const max = Math.min(prefix.length, s.length);
    while (i < max && prefix[i] === s[i]) i += 1;
    prefix = prefix.slice(0, i);
    if (!prefix) break;
  }
  return prefix;
}

/** Trim a common prefix back to the last sentence boundary. */
export function trimToSentence(prefix) {
  const text = prefix.trimEnd();
  const boundary = Math.max(
    text.lastIndexOf('. '),
    text.lastIndexOf('.\n'),
    text.lastIndexOf('? '),
    text.lastIndexOf('?\n'),
    text.lastIndexOf(': '),
    text.lastIndexOf(':\n'),
  );
  return boundary > 200 ? text.slice(0, boundary + 1) : text;
}
