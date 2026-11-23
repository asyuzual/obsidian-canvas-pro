import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  SUMMARY_MAX,
  cardsFromCanvas,
  groupOfCards,
  groupsFromCanvas,
  deriveFromText,
  stripMarkdown,
  truncate,
} from './card';

void test('strips Markdown but keeps visible words', () => {
  assert.equal(stripMarkdown('## **Bold** title'), 'Bold title');
  assert.equal(
    stripMarkdown('see [[GSE/L05 契约.canvas|第 5 讲]]'),
    'see 第 5 讲',
  );
  assert.equal(stripMarkdown('see [[GSE/L05 契约.canvas]]'), 'see L05 契约');
  assert.equal(
    stripMarkdown('[docs](https://x.y) and `code`'),
    'docs and code',
  );
});

void test('truncates by characters, not bytes', () => {
  assert.equal(truncate('一二三四五', 5), '一二三四五');
  assert.equal(truncate('一二三四五六', 5), '一二三四…');
});

void test('takes the first heading as title and next paragraph as summary', () => {
  const text =
    '## S · 背景（以前）\n写代码贵，要人一行行亲手写。\n\n第二段不要';
  assert.deepEqual(deriveFromText(text), {
    title: 'S · 背景（以前）',
    summary: '写代码贵，要人一行行亲手写。',
  });
});

void test('falls back to the first line when there is no heading', () => {
  assert.deepEqual(deriveFromText('\n\nplain first line\n\nbody'), {
    title: 'plain first line',
    summary: 'body',
  });
});

void test('stops the summary at the next heading', () => {
  assert.deepEqual(deriveFromText('# A\n## B\ntext'), {title: 'A'});
});

void test('returns an empty title for an empty card', () => {
  assert.deepEqual(deriveFromText('  \n '), {title: ''});
});

void test('caps the summary length', () => {
  const long = '字'.repeat(SUMMARY_MAX + 20);
  const {summary} = deriveFromText(`# T\n${long}`);
  assert.equal(Array.from(summary ?? '').length, SUMMARY_MAX);
});

void test('builds cards from a canvas file', () => {
  const cards = cardsFromCanvas(
    {
      nodes: [
        {
          id: 'a',
          type: 'text',
          x: 0,
          y: 0,
          width: 100,
          height: 50,
          text: '# Hi\nthere',
        },
        {
          id: 'b',
          type: 'file',
          x: 10,
          y: 20,
          width: 100,
          height: 50,
          file: 'GSE/卡片/S · 背景.md',
        },
        {
          id: 'c',
          type: 'file',
          x: 10,
          y: 20,
          width: 100,
          height: 50,
          file: 'n.md',
        },
        {id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 500},
        {id: 'e', type: 'text', x: 0, y: 0, width: 10, height: 10, text: ''},
      ],
    },
    path =>
      path === 'n.md' ? {title: 'Front', summary: '**Sum**'} : undefined,
  );
  assert.deepEqual(
    cards.map(c => [c.id, c.title, c.summary]),
    [
      ['a', 'Hi', 'there'],
      ['b', 'S · 背景', undefined],
      ['c', 'Front', 'Sum'],
    ],
  );
});

void test('reads labelled groups and skips unlabelled ones', () => {
  const groups = groupsFromCanvas({
    nodes: [
      {
        id: 'g',
        type: 'group',
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        label: ' ① 要什么 ',
      },
      {id: 'h', type: 'group', x: 0, y: 0, width: 10, height: 10},
      {id: 't', type: 'text', x: 0, y: 0, width: 10, height: 10, text: '# x'},
    ],
  });
  assert.deepEqual(
    groups.map(g => [g.id, g.label]),
    [['g', '① 要什么']],
  );
});

void test('puts each card in the smallest group around its centre', () => {
  const rect = (x: number, y: number, width: number, height: number) => ({
    x,
    y,
    width,
    height,
  });
  const card = (id: string, x: number, y: number) => ({
    id,
    kind: 'text' as const,
    rect: rect(x, y, 100, 50),
    title: id,
  });
  const map = groupOfCards(
    [
      card('in-both', 20, 20),
      card('outer-only', 300, 300),
      card('none', 900, 900),
    ],
    [
      {id: 'outer', rect: rect(0, 0, 500, 500), label: 'Outer'},
      {id: 'inner', rect: rect(0, 0, 200, 200), label: 'Inner'},
    ],
  );
  assert.deepEqual(
    [...map],
    [
      ['in-both', 'inner'],
      ['outer-only', 'outer'],
    ],
  );
});
