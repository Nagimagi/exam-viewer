import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function question(number, topic, type, options, stem) {
  return {
    id: `q${number}`,
    number,
    topic,
    type,
    multi: false,
    stem: { en: stem, zh: '' },
    explanation: { en: '', zh: '' },
    choices: options.map((text, i) => ({ key: String.fromCharCode(65 + i), text: { en: text, zh: '' } })),
    answer: { letters: ['A'], text: { en: 'A', zh: '' }, images: [] },
  };
}

function mirror(module, type, stem, options) {
  return {
    type,
    module,
    stem,
    options: options.map((textEn, i) => ({ key: String.fromCharCode(65 + i), textEn, text: `中${i}` })),
    answerText: 'A',
  };
}

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), 'examviewer-zhmerge-'));
  const examPath = path.join(dir, 'exam.json');
  const mirrorPath = path.join(dir, 'mirror.json');

  const exam = {
    schemaVersion: 1,
    id: 'fixture',
    code: 'FX-001',
    title: { en: 'Fixture exam', zh: '' },
    caseStudies: [],
    questions: [
      question(1, 'Section A', 'single', ['Use a prompt flow', 'Use a container'], 'You need to pick an option.'),
      question(2, 'Section A', 'single', ['Delete the index', 'Rebuild the index'], 'You need to refresh the index.'),
      question(3, 'Section B', 'single', ['Yes', 'No'], 'Does the solution meet the goal?'),
    ],
  };

  const payload = {
    banks: [
      {
        questions: [
          mirror('模块一', 'single', '您需要选择一个选项。', ['Use a prompt flow', 'Use a container']),
          mirror('模块一', 'single', '您需要刷新索引。', ['Delete the index', 'Rebuild the index']),
          mirror('模块二', 'judge', '您有一个 Microsoft Foundry 项目。', []),
        ],
      },
    ],
  };

  await writeFile(examPath, JSON.stringify(exam), 'utf8');
  await writeFile(mirrorPath, JSON.stringify(payload), 'utf8');
  return { examPath, mirrorPath };
}

function runMerge(examPath, mirrorPath, extra = []) {
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, 'tools', 'merge-zh.mjs'), '--exam', examPath, '--mirror', mirrorPath, ...extra],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test('merge-zh copies Chinese from anchored and in-order questions', async () => {
  const { examPath, mirrorPath } = await fixture();
  runMerge(examPath, mirrorPath);

  const merged = JSON.parse(await readFile(examPath, 'utf8'));
  const [q1, q2, q3] = merged.questions;

  assert.equal(q1.stem.zh, '您需要选择一个选项。');
  assert.deepEqual(q1.choices.map((c) => c.text.zh), ['中0', '中1']);
  assert.equal(q2.stem.zh, '您需要刷新索引。');
  assert.equal(q3.stem.zh, '', 'question without a confident counterpart keeps English');
  assert.equal(merged.zhSource.matchedQuestions, 2);
});

test('merge-zh --dry-run leaves the bank untouched', async () => {
  const { examPath, mirrorPath } = await fixture();
  const before = await readFile(examPath, 'utf8');

  runMerge(examPath, mirrorPath, ['--dry-run']);

  assert.equal(await readFile(examPath, 'utf8'), before);
});
