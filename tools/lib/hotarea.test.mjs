import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePng } from './png.mjs';
import { encodePng } from './pdfassets.mjs';
import { buildListGroups, findRectangles, groupBoxes, insideRect } from './boxes.mjs';
import {
  buildAreas, buildDragAreas, buildVocabulary, clusterOptionLines, correctText,
  findStatementRows, findTintedBands, highlightedLines, isUsableLabel, lineBox, parseBoxAnswers, similarity,
} from './hotarea.mjs';

function blankImage(width, height) {
  const data = Buffer.alloc(width * height * 3, 255);
  return { width, height, data };
}

function paintRect(image, x0, y0, x1, y1, color = [0, 0, 0]) {
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const i = (y * image.width + x) * 3;
      image.data[i] = color[0];
      image.data[i + 1] = color[1];
      image.data[i + 2] = color[2];
    }
  }
}

function outline(image, x0, y0, x1, y1) {
  for (let x = x0; x <= x1; x += 1) {
    paintRect(image, x, y0, x, y0);
    paintRect(image, x, y1, x, y1);
  }
  for (let y = y0; y <= y1; y += 1) {
    paintRect(image, x0, y, x0, y);
    paintRect(image, x1, y, x1, y);
  }
}

function textLine(text, x, y, height = 12) {
  const words = text.split(' ').map((word, i) => ({
    text: word,
    x: x + i * 60,
    y,
    w: Math.max(20, word.length * 6),
    h: height,
  }));
  return { text, words };
}

test('decodes the PNG flavour the importer writes', () => {
  const width = 3;
  const height = 2;
  const pixels = Buffer.from([
    255, 0, 0, 0, 255, 0, 0, 0, 255,
    10, 20, 30, 40, 50, 60, 70, 80, 90,
  ]);
  const decoded = decodePng(encodePng(width, height, 2, pixels));

  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.deepEqual([...decoded.data.subarray(0, 9)], [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.deepEqual([...decoded.data.subarray(9, 12)], [10, 20, 30]);
});

test('finds bordered boxes and keeps small tiles apart from lists', () => {
  const image = blankImage(200, 160);
  outline(image, 20, 20, 180, 100);      // dropdown list
  outline(image, 20, 120, 180, 140);     // option tile

  const rects = findRectangles(image);
  const { lists, tiles } = groupBoxes(rects);

  assert.equal(lists.length, 1);
  assert.ok(lists[0].y1 - lists[0].y0 >= 60);
  assert.ok(tiles.length >= 1);
  assert.ok(insideRect({ x: 40, y: 40, w: 60, h: 12 }, lists[0]));
});

test('builds a list group from borders plus the lines inside them', () => {
  const image = blankImage(200, 120);
  outline(image, 20, 20, 180, 100);
  const lines = [
    textLine('Standard', 30, 28),
    textLine('Global Standard', 30, 50),
    textLine('Global Provisioned', 30, 72),
    textLine('Deployment type:', 5, 5),
  ];

  const groups = buildListGroups(findRectangles(image), lines);

  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].options, ['Standard', 'Global Standard', 'Global Provisioned']);
});

test('detects highlighted rows and maps them to OCR lines', () => {
  const image = blankImage(120, 80);
  paintRect(image, 20, 30, 110, 44, [196, 227, 196]);

  const bands = findTintedBands(image);
  assert.equal(bands.length, 1);
  assert.equal(bands[0].y0, 30);

  const lines = [textLine('Standard', 24, 31), textLine('Global Standard', 24, 50)];
  const hit = highlightedLines(lines, bands);
  assert.deepEqual([...hit], [0]);
});

test('parses Box and Step answers from the PDF text', () => {
  const parsed = parseBoxAnswers('Box 2: Second answer\nStep 1: First step\nBox 1: First answer');
  assert.deepEqual(parsed.map((item) => `${item.label}=${item.text}`), [
    'Box 1=First answer',
    'Step 1=First step',
    'Box 2=Second answer',
  ]);
});

test('groups wrapped statement lines into Yes/No rows', () => {
  const lines = [
    textLine('Statements', 20, 10),
    textLine('Yes', 300, 10),
    textLine('No', 380, 10),
    textLine('Changing the content filtering', 20, 40),
    textLine('configuration resolves the issue.', 20, 54),
    textLine('The difference is consistent', 20, 90),
  ];

  const rows = findStatementRows(lines);
  assert.deepEqual(rows, [
    'Changing the content filtering configuration resolves the issue.',
    'The difference is consistent',
  ]);
});

test('uses the PDF answer when it matches an option and falls back to the highlight', () => {
  const lines = [
    textLine('Standard', 140, 28),
    textLine('Global Standard', 140, 50),
    textLine('Global Provisioned', 140, 72),
  ];
  const groups = [{
    x: 140, y: 28, bottom: 84,
    lines: [0, 1, 2],
  }];
  const highlighted = new Set([1]);

  const withPdf = buildAreas({
    groups,
    lines,
    highlighted,
    pdfAnswers: [{ label: 'Box 1', text: 'Global Standard' }],
    outsideLines: [textLine('Deployment type:', 5, 5)],
  });
  assert.equal(withPdf[0].answer, 'Global Standard');
  assert.equal(withPdf[0].source, 'pdf');
  assert.equal(withPdf[0].label, 'Deployment type');

  const fromHighlight = buildAreas({ groups, lines, highlighted, pdfAnswers: [], outsideLines: [] });
  assert.equal(fromHighlight[0].answer, 'Global Standard');
  assert.equal(fromHighlight[0].source, 'highlight');
});

test('drag-and-drop answers match the option pool, even when the PDF appends the explanation', () => {
  const pool = [
    'Pull an image from Docker Hub.',
    'Provision an on-premises Kubernetes cluster that is isolated from the internet.',
  ];
  const areas = buildDragAreas({
    pool,
    pdfAnswers: [
      { label: 'Step 1', text: 'Pull an image from Docker Hub. Azure Cognitive Services provides containers.' },
      { label: 'Step 2', text: 'Provision an on-premises Kubernetes cluster that is isolated from the internet. The solution must ensure' },
    ],
  });

  assert.equal(areas[0].answer, 'Pull an image from Docker Hub.');
  assert.equal(areas[1].answer, 'Provision an on-premises Kubernetes cluster that is isolated from the internet.');
  assert.equal(areas[0].source, 'pdf');
});

test('clusters option lines but not labels or code lines', () => {
  const lines = [
    textLine('Deployment type:', 5, 5),
    textLine('Standard', 30, 28),
    textLine('Global Standard', 30, 50),
    textLine('conditions:', 5, 90),
    textLine('ask_question', 40, 110),
    textLine('basic_chat', 40, 132),
  ];

  const clusters = clusterOptionLines(lines);
  assert.deepEqual(clusters.map((cluster) => cluster.options), [
    ['Standard', 'Global Standard'],
    ['ask_question', 'basic_chat'],
  ]);
});

test('repairs OCR slips against the bank vocabulary', () => {
  const vocabulary = buildVocabulary([
    'Select Tool call and set Action to Block.',
    'Select Tool call and set Action to Block.',
    'A system-assigned managed identity that is assigned the Storage Blob Data Reader role.',
    'Assign the Storage Blob Data Contributor role to the identity.',
    'Assign the Storage Blob Data Contributor role.',
    'Azure AI Search is used by the tenant.',
    'Azure AI Search and the tenant.',
    'Users ask the agent questions during chat.',
    'The agent answers chat messages.',
  ]);

  assert.equal(correctText('Select Toot call and set Action to Block.', vocabulary), 'Select Tool call and set Action to Block.');
  assert.equal(correctText('Data Contnbutor role', vocabulary), 'Data Contributor role');
  assert.equal(correctText('Azure A1 Search', vocabulary), 'Azure AI Search');
  assert.equal(correctText('tenant/8d3591aa-96b8-4737-ad09-OOf9b1ed35ad', vocabulary), 'tenant/8d3591aa-96b8-4737-ad09-00f9b1ed35ad');
});

test('leaves real words alone, including plurals and acronyms', () => {
  const vocabulary = buildVocabulary([
    'Users ask the agent questions during chat.',
    'The agent answers chat messages.',
    'Run the filter and the alert.',
    'Run the filter and the alert.',
    'The queue holds work items.',
    'The queue and the queue again.',
    'An ICS calendar invite is sent.',
    'An ICS calendar invite is created.',
  ]);

  assert.equal(correctText('during chats. use the', vocabulary, { loose: true }), 'during chats. use the');
  assert.equal(correctText('Send an alerts', vocabulary), 'Send an alerts');
  assert.equal(correctText('Storage Queue Data', vocabulary), 'Storage Queue Data');
  assert.equal(correctText('e na ICS', vocabulary), 'e na ICS');
});

test('drops code-like labels but keeps readable ones', () => {
  assert.equal(isUsableLabel('Deployment type'), true);
  assert.equal(isUsableLabel('type: l.'), false);
  assert.equal(isUsableLabel('condition :'), false);
  assert.equal(isUsableLabel('x'), false);
  assert.equal(isUsableLabel('content=[{'), false);
});

test('similarity prefers the closest option text', () => {
  assert.ok(similarity('Azure AI Search', 'Azure AI Search') === 1);
  assert.ok(similarity('Azure A1 Search', 'Azure AI Search') > 0.8);
  assert.ok(similarity('Azure AI Search', 'Microsoft Key Vault') < 0.3);
});

test('lineBox spans every word of a line', () => {
  const box = lineBox({ text: 'a b', words: [{ text: 'a', x: 5, y: 10, w: 10, h: 12 }, { text: 'b', x: 20, y: 10, w: 30, h: 12 }] });
  assert.deepEqual(box, { x: 5, y: 10, w: 45, h: 12 });
});
