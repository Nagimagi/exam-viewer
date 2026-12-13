/* ExamViewer — static question-bank viewer (no build step, no runtime deps). */

const LS_KEYS = {
  prefs: 'ev.v1.prefs',
  progress: 'ev.v1.progress',
  imported: 'ev.v1.imported',
  caseOpen: 'ev.v1.caseOpen',
};

const LANGS = ['en', 'zh', 'both'];

const state = {
  manifest: null,
  exams: new Map(),
  prefs: { lang: 'zh', theme: 'dark', showExplanation: true },
  progress: {},
  imported: [],
  route: { name: 'home' },
  filter: 'all',
  query: '',
  caseOpen: true,
  loadError: null,
};

/* ------------------------------------------------------------------ utils */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn('localStorage write failed', err);
    return false;
  }
}

function debounce(fn, ms = 250) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function toast(message, ms = 2200) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, ms);
}

/* ------------------------------------------------------------- html safety */

const ALLOWED_TAGS = new Set([
  'br', 'p', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'sup', 'sub',
  'ul', 'ol', 'li', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'code', 'pre', 'blockquote', 'hr', 'figure', 'figcaption', 'a',
]);
const ALLOWED_ATTRS = {
  img: new Set(['src', 'alt', 'title', 'width', 'height']),
  a: new Set(['href', 'title']),
};
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'form', 'input', 'button', 'textarea', 'select']);

function isSafeUrl(url, { image = false } = {}) {
  if (!url) return false;
  const v = String(url).trim();
  if (/^https?:\/\//i.test(v)) return true;
  if (image && /^data:image\//i.test(v)) return true;
  if (image && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) && !v.includes('..')) return true;
  return false;
}

function newlineTextNodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets = [];
  while (walker.nextNode()) targets.push(walker.currentNode);
  for (const node of targets) {
    const text = node.nodeValue;
    if (!text || !text.includes('\n')) continue;
    const frag = document.createDocumentFragment();
    text.split('\n').forEach((part, i) => {
      if (i > 0) frag.appendChild(document.createElement('br'));
      if (part) frag.appendChild(document.createTextNode(part));
    });
    node.parentNode.replaceChild(frag, node);
  }
}

function safeHtml(input) {
  if (input == null) return '';
  const src = String(input);
  if (!/<\/?[a-z][\s\S]*?>/i.test(src)) return escapeHtml(src).replace(/\n/g, '<br>');

  const doc = new DOMParser().parseFromString(`<div id="__root">${src}</div>`, 'text/html');
  const root = doc.getElementById('__root');
  if (!root) return '';

  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) { el.remove(); continue; }
    if (!ALLOWED_TAGS.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    const allowed = ALLOWED_ATTRS[tag];
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (!allowed || !allowed.has(name)) { el.removeAttribute(attr.name); continue; }
      const value = attr.value;
      if (name === 'src' && !isSafeUrl(value, { image: true })) el.removeAttribute(name);
      if (name === 'href') {
        if (!isSafeUrl(value)) el.removeAttribute(name);
        else { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
      }
    }
    if (tag === 'a') { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
  }
  newlineTextNodes(root);
  return root.innerHTML;
}

/* --------------------------------------------------------------- text model */

function blockOf(value) {
  if (value == null) return { en: '', zh: '' };
  if (typeof value === 'string') return { en: value, zh: '' };
  return { en: value.en || '', zh: value.zh || '' };
}

function hasZh(block) {
  const b = blockOf(block);
  return Boolean(b.zh && b.zh.trim());
}

function renderBlock(block, lang) {
  const b = blockOf(block);
  if (lang === 'zh' && b.zh) return safeHtml(b.zh);
  if (lang === 'en' && b.en) return safeHtml(b.en);
  if (lang === 'both') {
    const parts = [];
    if (b.en) parts.push(`<div class="en-block">${safeHtml(b.en)}</div>`);
    if (b.zh) parts.push(`<div class="zh-block">${safeHtml(b.zh)}</div>`);
    return `<div class="both">${parts.join('')}</div>`;
  }
  return safeHtml(b.en || b.zh);
}

function plainText(value) {
  const b = blockOf(value);
  return `${b.en} ${b.zh}`.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleText(exam) {
  const b = blockOf(exam.title);
  const preferred = state.prefs.lang === 'zh' ? b.zh : b.en;
  return preferred || b.en || b.zh || exam.code || exam.id;
}

function blockTitle(block) {
  const b = blockOf(block);
  const preferred = state.prefs.lang === 'zh' ? b.zh : b.en;
  return preferred || b.en || b.zh;
}

/* ------------------------------------------------------------------- data */

function normalizeHotAreas(raw) {
  if (!raw || !Array.isArray(raw.areas) || !raw.areas.length) return null;
  const areas = raw.areas
    .map((area, i) => ({
      label: String(area.label || `Box ${i + 1}`),
      options: Array.isArray(area.options) ? area.options.map((o) => String(o)).filter(Boolean) : [],
      answer: String(area.answer || ''),
      source: String(area.source || ''),
    }))
    .filter((area) => area.options.length || area.answer);
  if (!areas.length) return null;
  return { kind: String(raw.kind || 'hotspot'), areas };
}

function normalizeQuestion(raw, index) {
  const choices = Array.isArray(raw.choices)
    ? raw.choices.map((c, i) => ({
        key: String(c.key || String.fromCharCode(65 + i)).replace(/[^A-Za-z0-9_]/g, '').slice(0, 4) || String.fromCharCode(65 + i),
        text: blockOf(c.text),
      }))
    : [];
  const letters = Array.isArray(raw.answer?.letters)
    ? raw.answer.letters.map((l) => String(l).toUpperCase().trim()).filter(Boolean)
    : [];
  const type = raw.type || (letters.length > 1 ? 'multiple' : 'single');
  return {
    id: String(raw.id ?? `q${index + 1}`),
    number: Number(raw.number) || index + 1,
    topic: raw.topic == null ? '' : String(raw.topic),
    type,
    multi: Boolean(raw.multi ?? letters.length > 1),
    caseStudyId: raw.caseStudyId ? String(raw.caseStudyId) : '',
    stem: blockOf(raw.stem),
    explanation: blockOf(raw.explanation),
    choices,
    hotAreas: normalizeHotAreas(raw.hotAreas),
    answer: {
      letters,
      text: blockOf(raw.answer?.text),
      images: Array.isArray(raw.answer?.images) ? raw.answer.images.filter((u) => isSafeUrl(u, { image: true })) : [],
    },
    votes: Array.isArray(raw.votes)
      ? raw.votes
          .map((v) => ({ answer: String(v.answer || ''), percent: Number(v.percent) || 0, votes: Number(v.votes) || 0 }))
          .filter((v) => v.answer)
      : [],
  };
}

function normalizeExam(raw) {
  const questions = Array.isArray(raw.questions) ? raw.questions.map(normalizeQuestion) : [];
  const caseStudies = Array.isArray(raw.caseStudies)
    ? raw.caseStudies.map((cs, i) => ({
        id: String(cs.id ?? `cs${i + 1}`),
        title: blockOf(cs.title),
        body: blockOf(cs.body ?? cs.text),
        questionNumbers: Array.isArray(cs.questionNumbers) ? cs.questionNumbers : [],
      }))
    : [];
  return {
    schemaVersion: raw.schemaVersion || 1,
    id: String(raw.id || raw.slug || 'exam'),
    code: String(raw.code || ''),
    provider: String(raw.provider || ''),
    title: blockOf(raw.title),
    description: blockOf(raw.description),
    sourceUrl: String(raw.sourceUrl || ''),
    scrapedAt: String(raw.scrapedAt || ''),
    importedAt: String(raw.importedAt || ''),
    imported: Boolean(raw.imported),
    questions,
    caseStudies,
  };
}

function examStats(exam) {
  const prog = state.progress[exam.id] || {};
  let answered = 0;
  let correct = 0;
  let flagged = 0;
  for (const q of exam.questions) {
    const p = prog[q.id];
    if (!p) continue;
    if (p.flagged) flagged += 1;
    if (p.checked || p.revealed) {
      answered += 1;
      if (p.correct) correct += 1;
    }
  }
  return { total: exam.questions.length, answered, correct, flagged };
}

/* --------------------------------------------------------------- progress */

function progressFor(examId, qid) {
  const exam = (state.progress[examId] ||= {});
  if (!exam[qid]) exam[qid] = { selected: [], hot: {}, checked: false, correct: false, revealed: false, flagged: false, lang: null };
  if (!exam[qid].hot) exam[qid].hot = {};
  return exam[qid];
}

const saveProgress = debounce(() => writeJSON(LS_KEYS.progress, state.progress), 300);

function questionStatus(examId, qid) {
  const p = state.progress[examId]?.[qid];
  if (!p) return { status: '', flagged: false };
  if (p.checked && p.correct) return { status: 'correct', flagged: Boolean(p.flagged) };
  if (p.checked) return { status: 'wrong', flagged: Boolean(p.flagged) };
  if (p.revealed) return { status: 'seen', flagged: Boolean(p.flagged) };
  if (p.selected?.length || Object.keys(p.hot || {}).length) return { status: 'seen', flagged: Boolean(p.flagged) };
  return { status: '', flagged: Boolean(p.flagged) };
}

/* ------------------------------------------------------------------ theme */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#010102' : '#ffffff');
  $('#btn-theme')?.setAttribute('aria-pressed', theme === 'light' ? 'true' : 'false');
}

/* ----------------------------------------------------------------- router */

function parseRoute() {
  const hash = location.hash.replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'e' && parts[1]) {
    if (parts[2] === 'q' && parts[3]) {
      return { name: 'question', examId: parts[1], number: Number(parts[3]) };
    }
    return { name: 'exam', examId: parts[1] };
  }
  return { name: 'home' };
}

function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

/* -------------------------------------------------------------- rendering */

function render() {
  state.route = parseRoute();
  renderCrumbs();
  renderLangControl();
  const view = $('#view');
  if (state.route.name === 'question') renderQuestionPage(view);
  else if (state.route.name === 'exam') renderExamPage(view);
  else renderHome(view);
  attachImageFallbacks();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

/** Screenshots live in data/exams/<id>-assets and are not always deployed. */
function attachImageFallbacks() {
  for (const img of $$('#view img')) {
    if (img.dataset.fallbackBound) continue;
    img.dataset.fallbackBound = '1';
    const mark = () => {
      if (img.dataset.missing) return;
      img.dataset.missing = '1';
      img.classList.add('img-missing');
      const note = document.createElement('p');
      note.className = 'img-missing-note';
      note.textContent = '这张截图没有随题库一起发布（图片在本地 data/exams/ai-103-assets 目录），用本地服务器打开即可看到。';
      img.insertAdjacentElement('afterend', note);
    };
    if (img.complete && img.naturalWidth === 0) mark();
    else img.addEventListener('error', mark, { once: true });
  }
}

function renderCrumbs() {
  const el = $('#crumbs');
  const r = state.route;
  if (r.name === 'home') { el.innerHTML = ''; return; }
  const exam = state.exams.get(r.examId);
  const name = exam ? titleText(exam) : r.examId;
  const qPart = r.name === 'question' ? `<span class="sep">/</span><span class="nowrap">Question ${r.number}</span>` : '';
  el.innerHTML = `<a href="#/">题库</a><span class="sep">/</span><a class="crumb-title" href="#/e/${encodeURIComponent(r.examId)}">${escapeHtml(name)}</a>${qPart}`;
}

function renderLangControl() {
  for (const btn of $$('#lang-control .seg-btn')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === state.prefs.lang));
  }
}

function renderHome(view) {
  const exams = Array.from(state.exams.values());
  const cards = exams.map((exam) => {
    const s = examStats(exam);
    const pct = s.total ? Math.round((s.answered / s.total) * 100) : 0;
    const topicCount = new Set(exam.questions.map((q) => q.topic).filter(Boolean)).size;
    return `<a class="exam-card" href="#/e/${encodeURIComponent(exam.id)}">
      <div class="meta">
        ${exam.provider ? `<span class="badge">${escapeHtml(exam.provider)}</span>` : ''}
        ${exam.code ? `<span class="badge badge-accent">${escapeHtml(exam.code)}</span>` : ''}
        ${exam.imported ? '<span class="badge badge-warn">已导入</span>' : ''}
      </div>
      <h3>${escapeHtml(titleText(exam))}</h3>
      <div class="meta">
        <span class="mono">${s.total}</span> 题
        ${topicCount ? `<span>· ${topicCount} 个 topic</span>` : ''}
        ${exam.scrapedAt ? `<span>· 更新于 ${escapeHtml(exam.scrapedAt.slice(0, 10))}</span>` : ''}
      </div>
      <div class="progress-line" aria-hidden="true"><i style="width:${pct}%"></i></div>
      <div class="foot">
        <span class="small subtle">已答 ${s.answered}/${s.total}${s.answered ? ` · 正确 ${s.correct}` : ''}</span>
        <span class="spacer"></span>
        <span class="badge">${s.answered ? '继续' : '开始'}</span>
      </div>
    </a>`;
  }).join('');

  const err = state.loadError
    ? `<div class="error-box" style="margin-bottom:16px">
         <strong>题库清单加载失败。</strong>
         <p class="small muted" style="margin-top:6px">
           ${escapeHtml(state.loadError)}<br>
           如果你直接双击打开了 <code>index.html</code>，浏览器会禁止读取本地 JSON。请先运行
           <code>node tools/serve.mjs</code> 再访问 <code>http://127.0.0.1:5173</code>，或把站点部署到 GitHub Pages。
         </p>
       </div>`
    : '';

  view.innerHTML = `<div class="page">
    <section class="hero">
      <h1>把题库变成可以认真练习的界面</h1>
      <p>
        案例研究（case study）完整保留，可中英对照切换；练习进度、错题与标记都保存在本地。
        题库是纯静态 JSON，可以自带数据部署到 GitHub Pages，也可以随时从官方来源刷新。
      </p>
      <div class="hero-actions">
        ${exams.length ? `<a class="btn btn-primary" href="#/e/${encodeURIComponent(exams[0].id)}">开始练习</a>` : ''}
        <button class="btn btn-outline" data-action="import">导入题库</button>
        <a class="btn btn-ghost" href="#/e/sample-ai-103">查看示例</a>
      </div>
    </section>
    ${err}
    <div class="section-label" style="margin:8px 0 10px">题库 · ${exams.length}</div>
    ${exams.length
      ? `<div class="exam-grid">${cards}</div>`
      : `<div class="empty">还没有题库。运行 <code>node tools/scrape.mjs</code> 生成，或点击「导入题库」。</div>`}
  </div>`;
}

function renderExamPage(view) {
  const exam = state.exams.get(state.route.examId);
  if (!exam) { renderNotFound(view); return; }
  const s = examStats(exam);
  const pct = s.total ? Math.round((s.answered / s.total) * 100) : 0;
  const topics = [...new Set(exam.questions.map((q) => q.topic).filter(Boolean))];
  const caseCount = exam.caseStudies.length;
  const resume = exam.questions.find((q) => questionStatus(exam.id, q.id).status !== 'correct') || exam.questions[0];

  view.innerHTML = `<div class="page">
    <div class="page-head">
      <div style="min-width:0">
        <div class="meta" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          ${exam.provider ? `<span class="badge">${escapeHtml(exam.provider)}</span>` : ''}
          ${exam.code ? `<span class="badge badge-accent">${escapeHtml(exam.code)}</span>` : ''}
          ${exam.imported ? '<span class="badge badge-warn">本地导入</span>' : ''}
        </div>
        <h1 class="page-title">${escapeHtml(titleText(exam))}</h1>
        <p class="page-sub">
          ${exam.description.en ? escapeHtml(exam.description.en) : `${s.total} 道题 · ${topics.length} 个 topic · ${caseCount} 个案例研究`}
        </p>
      </div>
      <span class="spacer"></span>
      ${resume ? `<a class="btn btn-primary" href="#/e/${encodeURIComponent(exam.id)}/q/${resume.number}">${s.answered ? '继续练习' : '开始练习'}</a>` : ''}
    </div>

    <div class="stat-row">
      <div class="stat"><div class="k">题目</div><div class="v mono">${s.total}</div></div>
      <div class="stat"><div class="k">已答</div><div class="v mono">${s.answered}</div></div>
      <div class="stat"><div class="k">正确</div><div class="v mono" style="color:var(--ok)">${s.correct}</div></div>
      <div class="stat"><div class="k">进度</div><div class="v mono">${pct}%</div></div>
      <div class="stat"><div class="k">标记</div><div class="v mono" style="color:var(--warn)">${s.flagged}</div></div>
    </div>

    ${topics.length ? `<div class="section-label" style="margin-bottom:8px">Topics</div>
      <div class="topic-list">${topics.map((t) => `<span class="chip">Topic ${escapeHtml(t)}</span>`).join('')}</div>` : ''}

    <div class="section-label" style="margin:20px 0 8px">题库信息</div>
    <div class="card" style="padding:14px 16px;display:grid;gap:8px">
      <div class="small muted">来源：${exam.sourceUrl ? `<a href="${escapeHtml(exam.sourceUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-hover)">${escapeHtml(exam.sourceUrl)}</a>` : '本地导入 / 示例数据'}</div>
      <div class="small muted">抓取时间：<span class="mono">${escapeHtml(exam.scrapedAt || '—')}</span></div>
      <div class="small muted">刷新新题：运行 <code class="mono">npm run refresh</code> 重新抓取并翻译，再提交部署；详情见 README。</div>
    </div>

    <div class="section-label" style="margin:20px 0 8px">题目</div>
    <div class="qgrid" style="grid-template-columns:repeat(auto-fill,minmax(38px,1fr))">
      ${exam.questions.map((q) => {
        const st = questionStatus(exam.id, q.id);
        return `<a class="qcell" href="#/e/${encodeURIComponent(exam.id)}/q/${q.number}"
          data-status="${st.status}" data-flagged="${st.flagged ? 1 : 0}"
          title="Question ${q.number}">${q.number}</a>`;
      }).join('')}
    </div>
  </div>`;
}

function renderQuestionPage(view) {
  const exam = state.exams.get(state.route.examId);
  if (!exam) { renderNotFound(view); return; }
  const idx = exam.questions.findIndex((q) => q.number === state.route.number);
  if (idx < 0) { renderNotFound(view); return; }
  const q = exam.questions[idx];
  const p = progressFor(exam.id, q.id);
  const lang = LANGS.includes(p.lang) ? p.lang : state.prefs.lang;
  const caseStudy = q.caseStudyId ? exam.caseStudies.find((c) => c.id === q.caseStudyId) : null;
  const checked = Boolean(p.checked);
  const revealed = checked || Boolean(p.revealed);
  const letters = q.answer.letters;
  const isMulti = q.multi || letters.length > 1;

  view.innerHTML = `<div class="practice">
    <aside class="practice-side">
      <div class="side-head">
        <div class="side-filters" role="group" aria-label="筛选题目">
          ${[['all', '全部'], ['unanswered', '未答'], ['wrong', '错题'], ['flagged', '标记']]
            .map(([k, label]) => `<button class="chip" data-action="filter" data-filter="${k}" aria-pressed="${state.filter === k}">${label}</button>`)
            .join('')}
        </div>
        <input class="input" id="q-search" type="search" placeholder="搜索题号 / 关键词" value="${escapeHtml(state.query)}" spellcheck="false" />
      </div>
      <div class="side-scroll">
        <div class="qgrid" id="q-grid"></div>
        <p class="small subtle" id="q-count" style="margin-top:10px"></p>
      </div>
      <div class="side-legend">
        <span><i class="dot" style="background:var(--ok)"></i>正确</span>
        <span><i class="dot" style="background:var(--danger)"></i>错误</span>
        <span><i class="dot" style="background:var(--surface-3);border:1px solid var(--line-strong)"></i>已看</span>
        <span><i class="dot" style="background:var(--warn)"></i>标记</span>
      </div>
    </aside>

    <section class="practice-main">
      <div class="q-head">
        <a class="icon-btn mobile-back" href="#/e/${encodeURIComponent(exam.id)}" title="返回题目列表" aria-label="返回题目列表">←</a>
        <span class="q-index">QUESTION ${q.number} / ${exam.questions.length}</span>
        ${q.topic ? `<span class="badge">Topic ${escapeHtml(q.topic)}</span>` : ''}
        <span class="badge">${escapeHtml(typeLabel(q))}</span>
        ${lang !== 'en' && !hasZh(q.stem) ? '<span class="badge badge-muted" title="这道题还没有中文译文，显示英文原文">英文原文</span>' : ''}
        ${p.flagged ? '<span class="badge badge-warn">已标记</span>' : ''}
        <div class="q-toolbar">
          <div class="seg" role="group" aria-label="本题语言">
            ${[['en', 'EN'], ['zh', '中'], ['both', '双语']].map(([k, label]) =>
              `<button class="seg-btn" data-action="q-lang" data-lang="${k}" aria-pressed="${lang === k}">${label}</button>`).join('')}
          </div>
          <button class="icon-btn" data-action="toggle-flag" title="标记本题 (F)" aria-pressed="${p.flagged}">
            <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 21V4h9l-1.2 3.2L16 10H8" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>

      <h1 class="title" style="font-size:17px;margin-bottom:10px">Question ${q.number}</h1>

      ${caseStudy ? `<section class="case-panel" id="case-panel">
        <header class="case-head" data-action="toggle-case">
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M8 10l4 4 4-4" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span class="t">案例研究 · Case study</span>
          ${blockTitle(caseStudy.title) ? `<span class="badge case-title">${escapeHtml(blockTitle(caseStudy.title))}</span>` : ''}
          <span class="spacer"></span>
          <span class="case-note nowrap">C 折叠</span>
        </header>
        <div class="case-body ${state.caseOpen ? '' : 'collapsed'}">${renderBlock(caseStudy.body, lang)}</div>
      </section>` : ''}

      <article class="stem">${renderBlock(q.stem, lang)}</article>

      ${renderHotAreas(q, p, revealed)}

      <div class="choices" role="group" aria-label="选项" data-multi="${isMulti ? 1 : 0}">
        ${q.choices.map((c) => {
          const selected = p.selected.includes(c.key);
          const isCorrect = letters.includes(c.key);
          const attrs = [
            `data-action="choose"`,
            `data-key="${escapeHtml(c.key)}"`,
            `data-selected="${selected ? 1 : 0}"`,
            revealed && isCorrect ? 'data-correct="1"' : '',
            revealed && selected && !isCorrect ? 'data-incorrect="1"' : '',
            checked ? 'disabled' : '',
          ].filter(Boolean).join(' ');
          return `<button type="button" class="choice" ${attrs}>
            <span class="key">${escapeHtml(c.key)}</span>
            <span class="txt">${renderBlock(c.text, lang)}</span>
          </button>`;
        }).join('')}
      </div>

      <div class="q-toolbar" style="gap:8px">
        ${!checked && (q.choices.length || q.hotAreas) ? `<button class="btn btn-primary" data-action="submit">提交答案 <span class="mono small" style="opacity:.7">Enter</span></button>` : ''}
        ${!revealed ? `<button class="btn ${q.choices.length || q.hotAreas ? 'btn-outline' : 'btn-primary'}" data-action="reveal">${q.choices.length || q.hotAreas ? '显示答案' : '查看参考答案'}</button>` : ''}
        ${revealed ? '<button class="btn btn-primary" data-action="next">下一题 →</button>' : ''}
        ${checked || p.selected.length || Object.keys(p.hot || {}).length || p.revealed ? '<button class="btn btn-ghost" data-action="reset">重置</button>' : ''}
      </div>

      ${revealed ? renderAnswer(q, p, lang) : ''}

      <label class="note-box field">
        <span class="field-label">我的笔记</span>
        <textarea class="textarea" id="note-input" placeholder="记录解题思路、易错点…（只保存在本机）">${escapeHtml(p.note || '')}</textarea>
      </label>

      <div class="q-nav">
        ${idx === 0
          ? '<span class="btn btn-outline" aria-disabled="true" style="opacity:.4">← 上一题</span>'
          : `<a class="btn btn-outline" href="#/e/${encodeURIComponent(exam.id)}/q/${exam.questions[idx - 1].number}">← 上一题</a>`}
        <div class="seg" role="group" aria-label="语言">
          ${[['en', 'EN'], ['zh', '中'], ['both', '双语']].map(([k, label]) =>
            `<button class="seg-btn" data-action="q-lang" data-lang="${k}" aria-pressed="${lang === k}">${label}</button>`).join('')}
        </div>
        <span class="spacer"></span>
        ${idx === exam.questions.length - 1
          ? '<span class="btn btn-outline" aria-disabled="true" style="opacity:.4">下一题 →</span>'
          : `<a class="btn btn-outline" href="#/e/${encodeURIComponent(exam.id)}/q/${exam.questions[idx + 1].number}">下一题 →</a>`}
      </div>
    </section>
  </div>`;

  refreshGrid();
  const note = $('#note-input');
  if (note) note.addEventListener('input', debounce(() => { p.note = note.value; saveProgress(); }, 400));
}

function typeLabel(q) {
  const map = { hotspot: 'Hotspot', dragdrop: 'Drag & Drop', multiple: '多选题', single: '单选题', text: '填空' };
  return map[q.type] || (q.multi ? '多选题' : '单选题');
}

function renderHotAreas(q, p, revealed) {
  const hot = q.hotAreas;
  if (!hot) {
    const visual = q.type === 'hotspot' || q.type === 'dragdrop';
    if (!visual || !/<img/i.test(q.stem.en)) return '';
    return `<section class="hot-area">
      <div class="section-label">选项 · Hot area</div>
      <p class="small muted hot-hint">这份题库还没有解析截图里的选项。用 <span class="mono">node tools/extract-hotarea.mjs</span> 生成新数据后重新导入，就会出现下拉选项。</p>
    </section>`;
  }
  if (hot.kind === 'text') return '';

  const rows = hot.areas.map((area, index) => {
    const chosen = p.hot?.[index] || '';
    const hasOptions = area.options.length >= 2;
    const control = hasOptions
      ? `<select class="select" data-hot="${index}" ${revealed ? 'disabled' : ''}>
           <option value="">— 选择 —</option>
           ${area.options.map((option) => `<option value="${escapeHtml(option)}" ${chosen === option ? 'selected' : ''}>${escapeHtml(option)}</option>`).join('')}
         </select>`
      : `<span class="small muted">${revealed && area.answer ? escapeHtml(area.answer) : '—'}</span>`;

    let mark = '';
    if (revealed && area.answer) {
      if (!chosen) mark = `<span class="badge badge-ok">${escapeHtml(area.answer)}</span>`;
      else if (chosen === area.answer) mark = '<span class="badge badge-ok">✓</span>';
      else mark = `<span class="badge badge-danger">✗</span><span class="badge badge-ok">${escapeHtml(area.answer)}</span>`;
    }

    return `<div class="hot-row">
      <span class="hot-label">${escapeHtml(area.label)}</span>
      ${control}
      <span class="hot-mark">${mark}</span>
    </div>`;
  }).join('');

  return `<section class="hot-area">
    <div class="section-label">选项 · Hot area</div>
    ${rows}
  </section>`;
}

function renderAnswer(q, p, lang) {
  const letters = q.answer.letters;
  const hasLetters = letters.length > 0;
  const correct = p.checked ? p.correct : null;
  const answerBlock = blockOf(q.answer.text);
  const hasText = Boolean(answerBlock.en || answerBlock.zh);
  const images = q.answer.images.map((src) => `<img src="${escapeHtml(src)}" alt="answer" loading="lazy">`).join('');
  const answerText = hasText
    ? renderBlock(q.answer.text, lang)
    : (!q.answer.images.length && !hasLetters
      ? '<span class="muted">该题官方未给出可机读答案</span>'
      : '');
  const showBody = Boolean(answerText || images);
  const votes = q.votes.length
    ? `<div class="vote-bars">
        <div class="small subtle">社区投票分布</div>
        ${q.votes.map((v) => `<div class="vote-row">
          <span class="mono">${escapeHtml(v.answer)}</span>
          <span class="vote-track"><i style="width:${Math.max(0, Math.min(100, v.percent))}%"></i></span>
          <span class="vote-pct">${v.percent}%</span>
        </div>`).join('')}
      </div>`
    : '';

  const verdict = correct === null
    ? '<span class="badge">答案</span>'
    : correct
      ? '<span class="badge badge-ok">回答正确</span>'
      : '<span class="badge badge-danger">回答错误</span>';

  const explanation = blockOf(q.explanation);
  const explanationHtml = (explanation.en || explanation.zh)
    ? `<div class="explanation"><div class="section-label">解析 · Explanation</div><div class="answer-body">${renderBlock(q.explanation, lang)}</div></div>`
    : '';

  const mine = p.selected.length
    ? `<div class="small muted" style="margin-top:8px">你的选择：<span class="mono">${escapeHtml(p.selected.join(' '))}</span></div>`
    : '';

  return `<div class="answer-card">
    <div class="answer-head">
      <span class="section-label">正确答案</span>
      ${verdict}
      ${hasLetters ? `<span class="badge badge-ok mono">${escapeHtml(letters.join(' '))}</span>` : ''}
    </div>
    <div class="answer-body">${showBody ? answerText + images : ''}</div>
    ${mine}
    ${votes}
    ${explanationHtml}
  </div>`;
}

function refreshGrid() {
  const exam = state.exams.get(state.route.examId);
  const grid = $('#q-grid');
  if (!exam || !grid) return;
  const query = state.query.trim().toLowerCase();
  let visible = 0;
  grid.innerHTML = exam.questions.map((q) => {
    const st = questionStatus(exam.id, q.id);
    let show = true;
    if (state.filter === 'unanswered') show = !st.status;
    else if (state.filter === 'wrong') show = st.status === 'wrong';
    else if (state.filter === 'flagged') show = st.flagged;
    if (show && query) {
      const hay = `${q.number} ${plainText(q.stem)} ${titleText(exam)}`.toLowerCase();
      show = hay.includes(query);
    }
    if (!show) return '';
    visible += 1;
    const current = q.number === state.route.number;
    return `<a class="qcell" href="#/e/${encodeURIComponent(exam.id)}/q/${q.number}"
      data-status="${st.status}" data-flagged="${st.flagged ? 1 : 0}"
      ${current ? 'aria-current="true"' : ''} title="Question ${q.number}">${q.number}</a>`;
  }).join('');
  const count = $('#q-count');
  if (count) count.textContent = `显示 ${visible} / ${exam.questions.length} 题`;
}

function renderNotFound(view) {
  view.innerHTML = `<div class="page">
    <div class="empty">
      <p>找不到这个题库或题目。</p>
      <p class="small subtle" style="margin-top:8px">它可能已被删除，或还没有导入到当前浏览器。</p>
      <p style="margin-top:14px"><a class="btn btn-outline" href="#/">返回题库列表</a></p>
    </div>
  </div>`;
}

/* --------------------------------------------------------------- actions */

function setQuestionLang(lang) {
  if (!LANGS.includes(lang)) return;
  const exam = state.exams.get(state.route.examId);
  const q = exam?.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  const p = progressFor(exam.id, q.id);
  p.lang = lang;
  saveProgress();
  renderQuestionPage($('#view'));
}

function chooseOption(key) {
  const exam = state.exams.get(state.route.examId);
  const q = exam.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  const p = progressFor(exam.id, q.id);
  if (p.checked) return;
  const multi = q.multi || q.answer.letters.length > 1;
  if (multi) {
    p.selected = p.selected.includes(key) ? p.selected.filter((k) => k !== key) : [...p.selected, key].sort();
  } else {
    p.selected = [key];
  }
  saveProgress();
  renderQuestionPage($('#view'));
}

function submitAnswer() {
  const exam = state.exams.get(state.route.examId);
  const q = exam.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  if (!q.choices.length && !q.hotAreas) { revealAnswer(); return; }
  const p = progressFor(exam.id, q.id);

  if (!q.choices.length && q.hotAreas) {
    const chosen = q.hotAreas.areas.map((area, index) => (area.answer ? (p.hot?.[index] || '') : ''));
    if (!chosen.some(Boolean)) { toast('先选择一个选项'); return; }
    p.checked = true;
    p.revealed = true;
    p.correct = q.hotAreas.areas.every((area, index) => !area.answer || (p.hot?.[index] || '') === area.answer);
    saveProgress();
    renderQuestionPage($('#view'));
    if (p.correct) toast('回答正确');
    return;
  }

  if (!p.selected.length && q.answer.letters.length) { toast('先选择一个选项'); return; }
  p.checked = true;
  p.revealed = true;
  const expected = [...q.answer.letters].sort().join(',');
  const actual = [...p.selected].sort().join(',');
  p.correct = q.answer.letters.length ? expected === actual : false;
  saveProgress();
  renderQuestionPage($('#view'));
  if (p.correct) toast('回答正确');
}

function revealAnswer() {
  const exam = state.exams.get(state.route.examId);
  const q = exam.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  const p = progressFor(exam.id, q.id);
  p.revealed = true;
  p.checked = false;
  p.correct = false;
  saveProgress();
  renderQuestionPage($('#view'));
}

function resetQuestion() {
  const exam = state.exams.get(state.route.examId);
  const q = exam.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  const p = progressFor(exam.id, q.id);
  p.selected = [];
  p.hot = {};
  p.checked = false;
  p.correct = false;
  p.revealed = false;
  saveProgress();
  renderQuestionPage($('#view'));
}

function toggleFlag() {
  const exam = state.exams.get(state.route.examId);
  const q = exam.questions.find((x) => x.number === state.route.number);
  if (!q) return;
  const p = progressFor(exam.id, q.id);
  p.flagged = !p.flagged;
  saveProgress();
  renderQuestionPage($('#view'));
}

function goNext() {
  const exam = state.exams.get(state.route.examId);
  const idx = exam.questions.findIndex((q) => q.number === state.route.number);
  const next = exam.questions[idx + 1];
  if (next) navigate(`#/e/${encodeURIComponent(exam.id)}/q/${next.number}`);
  else if (state.filter === 'wrong' || state.filter === 'unanswered' || state.filter === 'flagged') {
    toast('已经是最后一题');
  }
}

function goPrev() {
  const exam = state.exams.get(state.route.examId);
  const idx = exam.questions.findIndex((q) => q.number === state.route.number);
  if (idx > 0) navigate(`#/e/${encodeURIComponent(exam.id)}/q/${exam.questions[idx - 1].number}`);
}

/* ---------------------------------------------------------------- import */

async function addImportedExam(raw) {
  const exam = normalizeExam({ ...raw, imported: true });
  if (!exam.questions.length) throw new Error('题库中没有 questions 数组或题目为空');
  exam.id = exam.id || `imported-${Date.now()}`;
  exam.importedAt = new Date().toISOString();
  const nextImported = state.imported.filter((e) => e.id !== exam.id).concat(exam);
  if (!writeJSON(LS_KEYS.imported, nextImported)) {
    throw new Error('浏览器本地存储空间不足，无法保存该题库（可先清空已导入题库，或改用 URL 导入）');
  }
  state.imported = nextImported;
  state.exams.set(exam.id, exam);
  return exam;
}

async function importFromUrl(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return addImportedExam(data);
}

async function importFromFile(file) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('不是合法的 JSON 文件'); }
  return addImportedExam(data);
}

function openImportDialog() {
  $('#import-error').hidden = true;
  $('#import-url').value = '';
  $('#import-dialog').showModal();
}

/* ---------------------------------------------------------------- events */

function bindEvents() {
  $('#lang-control').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-lang]');
    if (!btn) return;
    state.prefs.lang = btn.dataset.lang;
    writeJSON(LS_KEYS.prefs, state.prefs);
    if (state.route.name === 'question') {
      const exam = state.exams.get(state.route.examId);
      const q = exam?.questions.find((x) => x.number === state.route.number);
      if (q) { progressFor(exam.id, q.id).lang = btn.dataset.lang; saveProgress(); }
    }
    renderLangControl();
    if (state.route.name === 'question') renderQuestionPage($('#view'));
  });

  $('#btn-theme').addEventListener('click', () => {
    state.prefs.theme = state.prefs.theme === 'dark' ? 'light' : 'dark';
    writeJSON(LS_KEYS.prefs, state.prefs);
    applyTheme(state.prefs.theme);
  });

  $('#btn-import').addEventListener('click', openImportDialog);
  $('#btn-help').addEventListener('click', () => $('#help-dialog').showModal());

  $('#btn-pick-file').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await doImportWith(() => importFromFile(file));
  });
  $('#btn-do-import').addEventListener('click', async () => {
    const url = $('#import-url').value.trim();
    if (url) { await doImportWith(() => importFromUrl(url)); return; }
    $('#import-file').click();
  });
  $('#import-url').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#btn-do-import').click(); }
  });
  $('#btn-clear-imports').addEventListener('click', () => {
    state.imported = [];
    writeJSON(LS_KEYS.imported, []);
    for (const key of Array.from(state.exams.keys())) {
      if (state.exams.get(key)?.imported) state.exams.delete(key);
    }
    $('#import-dialog').close();
    toast('已清空导入的题库');
    render();
  });

  const zone = $('#drop-zone');
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', async (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) await doImportWith(() => importFromFile(file));
  });

  $('#view').addEventListener('change', (e) => {
    const select = e.target.closest('[data-hot]');
    if (!select) return;
    const exam = state.exams.get(state.route.examId);
    const q = exam?.questions.find((x) => x.number === state.route.number);
    if (!q) return;
    const p = progressFor(exam.id, q.id);
    const index = Number(select.dataset.hot);
    const value = select.value;
    if (value) p.hot[index] = value;
    else delete p.hot[index];
    saveProgress();
    refreshGrid();
  });

  $('#view').addEventListener('click', (e) => {    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'import') { openImportDialog(); return; }
    if (action === 'choose') { chooseOption(target.dataset.key); return; }
    if (action === 'submit') { submitAnswer(); return; }
    if (action === 'reveal') { revealAnswer(); return; }
    if (action === 'reset') { resetQuestion(); return; }
    if (action === 'next') { goNext(); return; }
    if (action === 'toggle-flag') { toggleFlag(); return; }
    if (action === 'q-lang') { setQuestionLang(target.dataset.lang); return; }
    if (action === 'toggle-case') {
      state.caseOpen = !state.caseOpen;
      writeJSON(LS_KEYS.caseOpen, state.caseOpen);
      $('#case-panel .case-body')?.classList.toggle('collapsed', !state.caseOpen);
      return;
    }
    if (action === 'filter') {
      state.filter = target.dataset.filter;
      $$('.side-filters .chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.filter === state.filter)));
      refreshGrid();
    }
  });

  $('#view').addEventListener('input', (e) => {
    if (e.target.id === 'q-search') {
      state.query = e.target.value;
      refreshGrid();
    }
  });

  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
    if (document.querySelector('dialog[open]')) return;

    if (e.key === '?') { e.preventDefault(); $('#help-dialog').showModal(); return; }
    if (e.key.toLowerCase() === 't') {
      state.prefs.theme = state.prefs.theme === 'dark' ? 'light' : 'dark';
      writeJSON(LS_KEYS.prefs, state.prefs);
      applyTheme(state.prefs.theme);
      return;
    }
    if (state.route.name !== 'question') return;

    if (/^[1-9]$/.test(e.key)) {
      const exam = state.exams.get(state.route.examId);
      const q = exam?.questions.find((x) => x.number === state.route.number);
      const choice = q?.choices[Number(e.key) - 1];
      if (choice) { e.preventDefault(); chooseOption(choice.key); }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const exam = state.exams.get(state.route.examId);
      const q = exam?.questions.find((x) => x.number === state.route.number);
      if (!q) return;
      const p = progressFor(exam.id, q.id);
      if (!p.checked && p.revealed) goNext();
      else if (!p.checked) submitAnswer();
      else goNext();
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'j') { e.preventDefault(); goNext(); }
    else if (k === 'k') { e.preventDefault(); goPrev(); }
    else if (k === 'f') { e.preventDefault(); toggleFlag(); }
    else if (k === 'c') { e.preventDefault(); $('#case-panel .case-head')?.click(); }
    else if (k === 'l') {
      e.preventDefault();
      const exam = state.exams.get(state.route.examId);
      const q = exam?.questions.find((x) => x.number === state.route.number);
      const cur = progressFor(exam.id, q.id).lang || state.prefs.lang;
      setQuestionLang(LANGS[(LANGS.indexOf(cur) + 1) % LANGS.length]);
    }
  });

  window.addEventListener('hashchange', render);
}

async function doImportWith(fn) {
  const err = $('#import-error');
  err.hidden = true;
  try {
    const exam = await fn();
    $('#import-dialog').close();
    toast(`已导入 ${titleText(exam)}（${exam.questions.length} 题）`);
    render();
    navigate(`#/e/${encodeURIComponent(exam.id)}`);
  } catch (e) {
    err.textContent = `导入失败：${e.message}`;
    err.hidden = false;
  }
}

/* ------------------------------------------------------------------ boot */

async function loadManifest() {
  try {
    const res = await fetch(new URL('data/index.json', document.baseURI), { cache: 'no-store' });
    if (!res.ok) throw new Error(`data/index.json 返回 HTTP ${res.status}`);
    const data = await res.json();
    state.manifest = data;
    const dataBase = new URL('data/index.json', document.baseURI);
    for (const entry of data.exams || []) {
      try {
        const res2 = await fetch(new URL(entry.file, dataBase), { cache: 'no-store' });
        if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
        const raw = await res2.json();
        const exam = normalizeExam({ ...raw, id: raw.id || entry.id });
        state.exams.set(exam.id, exam);
      } catch (e) {
        console.warn('exam load failed', entry, e);
      }
    }
  } catch (e) {
    state.loadError = e.message;
  }

  for (const raw of state.imported) {
    try { state.exams.set(raw.id, normalizeExam(raw)); } catch (e) { console.warn('imported exam invalid', e); }
  }
}

async function boot() {
  state.prefs = { ...state.prefs, ...readJSON(LS_KEYS.prefs, {}) };
  if (!LANGS.includes(state.prefs.lang)) state.prefs.lang = 'zh';
  state.progress = readJSON(LS_KEYS.progress, {});
  state.imported = readJSON(LS_KEYS.imported, []);
  state.caseOpen = readJSON(LS_KEYS.caseOpen, true);
  applyTheme(state.prefs.theme || 'dark');
  bindEvents();
  await loadManifest();
  render();
  document.body.dataset.ready = '1';
}

boot();
