import assert from 'node:assert/strict';
import {test} from 'node:test';
import fc from 'fast-check';
import {check} from './property';
import {SavedCardIndexes} from './card-embed-cache';
import {savedCards} from './card-embed-data';

const id = 'ddfc4fde-597b-4d87-950d-605db2c29387';
const file = (path = 'a.canvas', size = 512) => ({
  path,
  stat: {size, mtime: 1},
});
const raw = (text: string) =>
  JSON.stringify({
    nodes: [{id: 'a', canvasProNode: 'a', canvasProId: id, type: 'text', text}],
  });

void test('cached embeds match a fresh parse after edits, replacement, eviction and repeated visits', () =>
  check(
    fc.asyncProperty(
      fc.array(
        fc.constantFrom(
          'read',
          'edit',
          'delete',
          'size',
          'time',
          'replace',
          'invalid',
        ),
        {minLength: 1, maxLength: 24},
      ),
      async operations => {
        let source = file();
        let content = raw('initial');
        let reads = 0;
        const cache = new SavedCardIndexes<typeof source>(() => {
          reads++;
          return Promise.resolve(content);
        });
        for (const [index, op] of operations.entries()) {
          if (op !== 'read') {
            content = raw('value ' + index);
            switch (op) {
              case 'edit':
                cache.invalidate(source.path);
                break;
              case 'delete':
                content = '{}';
                cache.invalidate(source.path);
                break;
              case 'time':
                source.stat.mtime++;
                break;
              case 'size':
                source.stat.size++;
                break;
              case 'replace':
                source = {...source};
                break;
              case 'invalid':
                content = '{';
                cache.invalidate(source.path);
                await assert.rejects(cache.get(source));
                content = raw('recovered');
                break;
            }
          }
          const lookup = await cache.get(source);
          assert.deepEqual(lookup(id), savedCards(content)(id));
          const before = reads;
          assert.equal(await cache.get(source), lookup);
          assert.equal(reads, before);
        }
      },
    ),
  ));

void test('a delayed read or error cannot repopulate or evict a newer revision', async () => {
  const source = file();
  for (const fail of [false, true]) {
    let finish!: () => void;
    const old = new Promise<string>((resolve, reject) => {
      finish = () => (fail ? reject(Error('failed')) : resolve(raw('old')));
    });
    let reads = 0;
    const cache = new SavedCardIndexes(() =>
      ++reads === 1 ? old : Promise.resolve(raw('new')),
    );
    const pending = cache.get(source);
    assert.equal(pending, cache.get(source));
    cache.invalidate(source.path);
    const next = await cache.get(source);
    finish();
    if (fail) await assert.rejects(pending);
    else await pending;
    assert.equal(await cache.get(source), next);
    assert.deepEqual(next(id), savedCards(raw('new'))(id));
    assert.equal(reads, 2);
  }
});

void test('limits retain the most recently used files and bypass oversized sources', async () => {
  const mb = 1024 * 1024;
  const cache = new SavedCardIndexes(() => Promise.resolve(raw('ok')));
  const files = Array.from({length: 9}, (_, i) => file(i + '.canvas'));
  const indexes = await Promise.all(files.slice(0, 8).map(f => cache.get(f)));
  await cache.get(files[0]);
  await cache.get(files[8]);
  assert.equal(await cache.get(files[0]), indexes[0]);
  assert.notEqual(await cache.get(files[1]), indexes[1]);
  const a = file('large.canvas', 9 * mb);
  const large = await cache.get(a);
  const oversized = file('huge.canvas', 17 * mb);
  assert.notEqual(await cache.get(oversized), await cache.get(oversized));
  assert.equal(await cache.get(a), large);
  await cache.get(file('second.canvas', 8 * mb));
  assert.notEqual(await cache.get(a), large);
});
