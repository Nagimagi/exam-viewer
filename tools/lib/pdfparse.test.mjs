import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExamText, toExamJson } from './pdfparse.mjs';

const DUMP = `AI-103
Developing AI Apps and Agents on Azure
店铺：IT认证考试服务店铺：IT认证考试服务
===== PAGE 2 =====
Plan and manage an Azure AI solution
Testlet 1
Case Study
This is a case study. Case studies are not timed separately from other exam sections.
To answer the case study questions, you will need to reference information that is provided in the case.
To start the case study
To display the first question in this case study, select the "Question" button to return to the question.
Overview
Fabrikam builds agent-
based solutions.
Requirements
Data must stay in the EU.
QUESTION 1
HOTSPOT
You need to configure the deployment for Agent1.
What should you configure?
Hot Area:
Correct Answer:
Section: (none)
Explanation/Reference:
Explanation:
Box 1: Standard
Box 2: Opt out of automatic model version upgrades
===== PAGE 5 =====
QUESTION 2
You need to configure Agent1 filtering.
What should you use?
A. prompt shields
B. violence filtering
Correct Answer: B
Section: (none)
Explanation/Reference:
Explanation:
Because reasons.
QUESTION 1
You have a Microsoft Foundry project.
What should you do?
A. Option one
B. Option two
Correct Answer: A
Section: (none)
Explanation/Reference:
Explanation:
Because other reasons.
`;

test('splits sections, testlet case study and standalone questions', () => {
  const { sections, caseStudies, questions } = parseExamText(DUMP);
  assert.equal(sections.length, 1);
  assert.equal(questions.length, 3);
  assert.deepEqual(questions.map((q) => q.number), [1, 2, 3]);
  assert.equal(questions[0].caseStudyId, 'cs1');
  assert.equal(questions[1].caseStudyId, 'cs1');
  assert.equal(questions[2].caseStudyId, '');
  assert.equal(caseStudies.length, 1);
  assert.deepEqual(caseStudies[0].questionNumbers, [1, 2]);
});

test('keeps hyphenated words and strips the watermark', () => {
  const { caseStudies } = parseExamText(DUMP);
  assert.match(caseStudies[0].body.en, /Fabrikam builds agent-based solutions/);
  assert.doesNotMatch(caseStudies[0].body.en, /IT认证考试服务/);
  assert.doesNotMatch(caseStudies[0].body.en, /To start the case study/);
});

test('handles code options printed before the letter', () => {
  const dump = `Plan and manage an Azure AI solution
Testlet 1
Case Study
This is a case study.
To display the first question in this case study, select the "Question" button to return to the question.
Overview
Fabrikam.
QUESTION 1
You need to pick the right tool choice.
What should you add?
tool_choice={“required”}
A.
tool_choice={“auto”}
B.
Correct Answer: A
Section: (none)
Explanation/Reference:
Explanation:
Because the required tool choice forces a call.
`;
  const exam = toExamJson(parseExamText(dump));
  const q = exam.questions[0];
  assert.equal(q.stem.en, 'You need to pick the right tool choice. What should you add?');
  assert.deepEqual(q.choices.map((c) => [c.key, c.text.en]), [
    ['A', 'tool_choice={“required”}'],
    ['B', 'tool_choice={“auto”}'],
  ]);
  assert.deepEqual(q.answer.letters, ['A']);
});

test('parses hotspot box answers, letters and explanations', () => {  const exam = toExamJson(parseExamText(DUMP));
  const [q1, q2, q3] = exam.questions;
  assert.equal(q1.type, 'hotspot');
  assert.deepEqual(q1.answer.letters, []);
  assert.match(q1.answer.text.en, /Box 1: Standard/);
  assert.match(q1.answer.text.en, /Box 2: Opt out/);
  assert.deepEqual(q2.answer.letters, ['B']);
  assert.deepEqual(q2.choices.map((c) => c.key), ['A', 'B']);
  assert.match(q1.explanation.en, /Box 1/);
  assert.match(q3.explanation.en, /other reasons/);
  assert.equal(q3.answer.letters.join(''), 'A');
});
