import test from 'node:test';
import assert from 'node:assert/strict';
import { translateHtmlWith, splitHtml } from '../translate.mjs';

test('translates text runs and keeps markup intact', async () => {
  const html = 'You need to <b>configure</b> the agent.<br><img src="https://example.com/a.png">';
  const out = await translateHtmlWith(html, async (texts) => {
    assert.deepEqual(texts, ['You need to ', 'configure', ' the agent.']);
    return ['你需要', '配置', '该智能体。'];
  });
  assert.equal(out, '你需要<b>配置</b>该智能体。<br><img src="https://example.com/a.png">');
});

test('keeps whitespace-only tokens untouched and skips empty input', async () => {
  const out = await translateHtmlWith('A <br> B', async (texts) => texts.map((t) => t.toUpperCase()));
  assert.equal(out, 'A <br> B');
  assert.equal(await translateHtmlWith('   ', async () => []), '   ');
});

test('rejects a translator that drops segments', async () => {
  await assert.rejects(
    translateHtmlWith('one<br>two', async () => ['only one']),
    /translator returned 1 result\(s\) for 2 segment/,
  );
});

test('splitHtml keeps tags as separate tokens', () => {
  assert.deepEqual(splitHtml('a<br>b'), ['a', '<br>', 'b']);
});
