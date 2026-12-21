import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {cardEmbed, embedId, assignIdentity} from './card-link-data';
import {savedCards, liveCards, excerpt} from './card-embed-data';

const base = {
  id: 'source',
  type: 'text' as const,
  x: 0,
  y: 0,
  width: 200,
  height: 120,
  text: 'original',
};

void test('only complete Canvas Pro fragments enter the card renderer', () =>
  check(
    fc.property(fc.uuid(), fc.nat(), (id, i) => {
      const path = '中文 路径/Notes (' + i + ').canvas';
      const text = cardEmbed(path, id);
      assert.equal(text, '![[' + path + '#^cp-' + id + ']]');
      const fragment = text.slice(text.indexOf('#'), -2);
      assert.equal(embedId(fragment), id);
      for (const other of [
        undefined,
        '',
        '#^' + id,
        '#' + id,
        fragment + 'x',
        fragment.slice(1),
      ])
        assert.equal(embedId(other), undefined);
      for (const bad of ['#', '|', '[', ']'])
        assert.throws(() => cardEmbed(bad + path, id));
    }),
  ));

void test('open and closed sources require the original card identity and reject duplicate and recycled IDs', () =>
  check(
    fc.property(fc.uuid(), fc.string(), (id, text) => {
      const card = assignIdentity({...base, text}, id);
      const copy = {...card, id: 'copy'};
      const disk = savedCards(JSON.stringify({nodes: [copy, card]}));
      let reads = 0;
      const open = liveCards(key => {
        reads++;
        return key === 'copy' ? copy : card;
      });
      assert.deepEqual(disk(id), card);
      for (const lookup of [open, disk]) {
        assert.equal(lookup(id, 'copy'), undefined);
        assert.equal(lookup('deleted', base.id), undefined);
        assert.deepEqual(lookup(id, base.id), card);
      }
      assert.equal(reads, 3);
      assert.equal(
        savedCards(JSON.stringify({nodes: [card, card]}))(id),
        undefined,
      );
      assert.equal(
        savedCards(JSON.stringify({nodes: [copy, base]}))(id),
        undefined,
      );
    }),
  ));

void test('a plain ATX heading becomes a title without changing Markdown or the original card', () =>
  check(
    fc.property(
      fc.string(),
      fc.integer({min: 1, max: 6}),
      fc.constantFrom('1', '3', '#F1eF23'),
      (markdown, level, color) => {
        const text = '#'.repeat(level) + ' Critical section\r\n' + markdown;
        const data = {...base, text, color};
        assert.deepEqual(excerpt(data), {
          title: 'Critical section',
          markdown,
          color,
        });
        assert.equal(data.text, text);
        const rich = '# **Bold**\n' + markdown;
        assert.equal(excerpt({...data, text: rich})?.markdown, rich);
        assert.equal(
          excerpt({...data, color: 'var(--not-a-color)'})?.color,
          undefined,
        );
      },
    ),
  ));

void test('file embeds retain note subpaths and never expand an entire nested canvas', () => {
  const file = {
    ...base,
    type: 'file' as const,
    file: 'Test.md',
    subpath: '#Hello',
  };
  assert.equal(excerpt(file)?.markdown, '![[Test.md#Hello]]');
  assert.equal(
    excerpt({...file, file: 'child.canvas'})?.markdown,
    '[[child.canvas#Hello]]',
  );
  assert.equal(excerpt({...file, file: 'injected]]![[other.md'})?.markdown, '');
  assert.equal(
    excerpt({...base, type: 'link', url: 'javascript:alert(0)'})?.markdown,
    '',
  );
});
