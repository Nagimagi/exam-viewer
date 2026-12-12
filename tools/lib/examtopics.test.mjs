import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePage, attachCaseStudies } from './examtopics.mjs';
import { htmlToText, splitHtmlAtTextOffset, textWithMap } from './html.mjs';

const CASE = 'Case Study<br />This is a case study scenario.<br />Overview<br />Fabrikam builds agents with Microsoft Foundry.<br />Requirements<br />Data must stay in the EU.<br />';

function card({ id, number, body, choices = '', answer = 'B', chart = '' }) {
  const choiceHtml = choices
    ? `<div class="question-choices-container"><ul class="choice-listAr">${choices}</ul></div>`
    : '<div class="question-choices-container"></div>';
  const chartHtml = chart ? `<div class="answer-chart" data-chart="${chart}"></div>` : '';
  return `
  <div class="card exam-question-card" id="qqq${number}">
    <div class="card-header"><strong>Question #${number}</strong> (Topic: Exam A)
      <span class="question-title-topic pull-right">Topic 1</span></div>
    <div class="card-body question-body" data-id="${id}">
      <p class="card-text">${body}</p>
      ${choiceHtml}
      <a id="revealButton${id}">Reveal Solution</a>
      <span class="badge badge-pill badge-light"> 7</span>
      <div class="card-text question-answer bg-light" id="ccc${id}">
        <strong>Correct Answer:</strong>
        <strong class="ml-1">${answer}</strong>
        ${chartHtml}
      </div>
    </div>
  </div>`;
}

function choice(key, text, extra = '') {
  return `<li class="multi-choice-item" ${extra}><span class="multi-choice-letter" data-choice-letter="${key}"> ${key}. </span>${text}</li>`;
}

const PAGE = `<html><head>
<title>XX-999 Sample - Free Questions | ExamTopics</title>
<meta name="description" content="Free, Actual and Latest Practice Test for those who are preparing for XX-999 Building Agents." />
</head><body>
<span>Viewing page 1 out of 3 pages.</span>
${card({
  id: '1001',
  number: 1,
  body: `${CASE}You need to choose a deployment.<br />What should you configure?`,
  choices: choice('A', 'Option one') + choice('B', 'Option two'),
  answer: 'B',
  chart: '[{&quot;answer&quot;:&quot;B&quot;,&quot;percent&quot;:75,&quot;votes&quot;:9}]',
})}
${card({
  id: '1002',
  number: 2,
  body: `${CASE}You need to select two services.<br />Which two should you use?`,
  choices: choice('A', 'Service one') + choice('B', 'Service two') + choice('C', 'Service three'),
  answer: 'A C',
})}
${card({
  id: '1003',
  number: 3,
  body: 'HOTSPOT<br />You are configuring a filter.<br />Select the correct option.<br /><img src="https://example.com/img1.png">',
  answer: '<img src="https://example.com/answer.png">',
})}
</body></html>`;

test('parses metadata, questions, choices and answers', () => {
  const { meta, questions } = parsePage(PAGE);
  assert.equal(meta.title, 'XX-999 Building Agents');
  assert.equal(meta.totalPages, 3);
  assert.equal(meta.loginWall, false);
  assert.equal(questions.length, 3);

  const q2 = questions[1];
  assert.equal(q2.id, '1002');
  assert.equal(q2.topic, '1');
  assert.equal(q2.type, 'multiple');
  assert.equal(q2.multi, true);
  assert.deepEqual(q2.answer.letters, ['A', 'C']);
  assert.deepEqual(q2.choices.map((c) => c.key), ['A', 'B', 'C']);
  assert.equal(q2.choices[0].text.en, 'Service one');

  const q1 = questions[0];
  assert.deepEqual(q1.answer.votes, [{ answer: 'B', percent: 75, votes: 9 }]);
  assert.equal(q1.discussions, 7);

  const q3 = questions[2];
  assert.equal(q3.type, 'hotspot');
  assert.deepEqual(q3.answer.images, ['https://example.com/answer.png']);
  assert.deepEqual(q3.answer.letters, []);
});

test('lifts the repeated case-study prefix out of each question', () => {
  const { questions } = parsePage(PAGE);
  const { questions: qs, caseStudies } = attachCaseStudies(questions);

  assert.equal(caseStudies.length, 1);
  assert.deepEqual(caseStudies[0].questionNumbers, [1, 2]);
  assert.match(caseStudies[0].body.en, /Fabrikam builds agents/);
  assert.doesNotMatch(caseStudies[0].body.en, /What should you configure|Which two should you use/);

  assert.equal(htmlToText(qs[0].stemHtml), 'You need to choose a deployment.\nWhat should you configure?');
  assert.equal(htmlToText(qs[1].stemHtml), 'You need to select two services.\nWhich two should you use?');
  assert.equal(qs[2].caseStudyId, '');
  assert.equal(htmlToText(qs[2].stemHtml).startsWith('You are configuring a filter.'), true);
});

test('does not merge adjacent but different case studies', () => {
  const other = CASE.replace('Fabrikam', 'Tailspin');
  const page = `<html><body>
  ${card({ id: '2001', number: 1, body: `${CASE}You need to pick one.<br />Which one?`, choices: choice('A', 'x'), answer: 'A' })}
  ${card({ id: '2002', number: 2, body: `${other}You need to pick two.<br />Which two?`, choices: choice('A', 'x') + choice('B', 'y'), answer: 'A B' })}
  </body></html>`;
  const { questions } = parsePage(page);
  const { caseStudies } = attachCaseStudies(questions);
  assert.equal(caseStudies.length, 2);
  assert.match(caseStudies[0].body.en, /Fabrikam/);
  assert.match(caseStudies[1].body.en, /Tailspin/);
});

test('text offsets map back to html boundaries', () => {
  const html = 'Intro line.<br />Second <b>paragraph</b> here.';
  const text = htmlToText(html);
  assert.equal(text, 'Intro line.\nSecond paragraph here.');
  const cut = splitHtmlAtTextOffset(html, 'Intro line.\n'.length);
  assert.equal(htmlToText(cut[1]), 'Second paragraph here.');
  assert.equal(textWithMap(html).text.trim(), text);
});
