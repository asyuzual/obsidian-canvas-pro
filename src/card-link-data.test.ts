import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {
  assignIdentity,
  clearCopiedLinks,
  identity,
  cardLink,
  validAddress,
  ownsAddress,
} from './card-link-data';

const original = {
  type: 'text' as const,
  id: 'old',
  text: 'Title',
  x: 20,
  y: 20,
  width: 200,
  height: 100,
};

void test('renaming or moving preserves identity while a copied extension never redirects the original', () =>
  check(
    fc.property(fc.uuid(), fc.string(), fc.integer(), (id, text, x) => {
      const linked = assignIdentity(original, id);
      const moved = {...linked, x, text};
      const copy = {...moved, id: 'new'};
      assert.equal(identity(moved), id);
      assert.equal(identity(copy), undefined);
      clearCopiedLinks({nodes: [copy, moved]});
      assert.deepEqual(copy, {...original, x, text, id: 'new'});
      assert.equal(identity(moved), id);
      assert.equal(identity(assignIdentity(copy, id)), id);
    }),
  ));

void test('link parameters round-trip through Markdown even for non-ASCII paths and delimiters', () =>
  check(
    fc.property(fc.uuid(), fc.nat(), fc.string(), (id, i, text) => {
      const path = '知识库/A (+)&空格 ' + i + '.canvas';
      const vault = '示例+A & B';
      const node = assignIdentity({...original, id: 'node (+)&' + i, text}, id);
      const link = cardLink(vault, path, node);
      const url = new URL(link.slice(link.lastIndexOf('](obsidian:') + 2, -1));
      assert.equal(url.hostname, 'canvas-pro-card');
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        vault,
        id,
        path,
        node: node.id,
      });
      assert.ok(validAddress({path, node: node.id}));
      assert.ok(!validAddress({path: '../' + path, node: node.id}));
    }),
  ));

void test('restored parents and duplicate cards cannot take over a moved link', () =>
  check(
    fc.property(fc.nat(), fc.uuid(), (number, node) => {
      const path = 'child ' + number + '.canvas';
      const prior = {path, node};
      assert.ok(ownsAddress(undefined, path, node));
      assert.ok(ownsAddress(prior, path, node));
      assert.ok(!ownsAddress(prior, 'parent.canvas', node));
      assert.ok(!ownsAddress(prior, path, node + '-copy'));
    }),
  ));
